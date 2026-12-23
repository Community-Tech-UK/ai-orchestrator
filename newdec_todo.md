# New December list: make Harness learn, run itself, and show what it did

18 December 2026, corrected on 19 December. This is a list of ideas, not a plan. You approved it on 21 December
(see "Seven decisions for you"). Nothing in it is built; ten plans were written from it on 21 and 22 December (`docs/plans/2026-12-21-newdec-01` to `-10`), and the file is untracked. It
follows `claude_dec-todo.md` (4 December) and tries not to repeat that list or its thirteen plans; where an idea
comes close to one of them, a "Near:" line says so.

## The short answer

Harness already does a lot by itself. In the two weeks since 4 December the Plan Queue landed 510 jobs, 215 of
them between 23:00 and 08:00 Istanbul time. The deep dive into Harness and the 22 projects beside it found three
things holding it back, and a way round each that someone else's project already uses.

1. **Harness does not learn from its own work.** Three in five jobs fail their first check (354 of 583 since
   1 December). Jobs that needed a second check round or more used about four fifths of the queue's tokens.
   Every reviewer finding is stored, and no later job is ever shown one. The seven lessons you approved in
   November have reached no session.
2. **You are still the starter.** Of the 227 runs of plans in those two weeks, 165 were started from the Plan
   Queue page or by a chat told to start them. The other 62 were repair runs the queue started itself. None was
   started by a schedule. On 17 December the automatic start of the night's live checks hit a network fault and
   was recorded as a success, so that night's run never started.
3. **Nothing gathers what finished into one view.** The "while you were away" summary reads loops only, and no
   loop has run since September. Each queue run ends with a note to its own chat, and no job shows the commit it
   landed.

Loops are the fourth theme. You asked for "really powerful loops". Of the old loop engine's 141 runs, 22 completed
and 32 more ended waiting for your review, and it has been idle since 23 September. This list rebuilds loops as
"goals" that the Plan Queue runs (Decision 1).

## The ten that matter most

| # | Item | What changes for you | Size |
|---|---|---|---|
| 1 | Reviewer findings become the next worker's checklist | Aims at fewer failed rounds, so more lands on the same allowance | M |
| 2 | One list of lessons that writes and retires itself | Aims to stop repeated mistakes; no approval clicks | M |
| 11, 12 | The queue starts plans and live checks by itself; plans can say "needs X first" | No more pasted "work through the plans" prompts | L, S |
| 19 | Split or re-plan before the stronger model | Aims at the costliest sixth of jobs, which take over half the tokens | M |
| 20, 22 | Live checks that reach every file | The same 46 files stop being cut off every night | M |
| 31, 32 | "Since you last looked" and a "Finished" review | One place to see what landed overnight and what it changed | M |
| 21 | Worker follow-ups go somewhere | About 640 notes stop sitting unread on job rows | M |
| 26, 27 | Goals run through the Plan Queue, with a finish test Harness runs | "Keep going until done" that ends without your sign-off | L, M |
| 13 | A run lost to a connection error is retried | No more nights silently skipped | S |
| 4, 5 | A replay set of real mistakes, then a weekly improver | Self-learning that can be measured | M, L |

## How to read this

- Items are numbered 1 to 45 so you can answer by number. Sizes: S is a day of queue work or less, M is a few
  steps, L is a plan of its own.
- Where an idea came from another project, the item says which. I re-read each such claim in that project's own
  code or pages.
- Almost nothing here adds a step for you. Where an item needs your say, it points at one of seven decisions. Two
  more name something that is yours to give: a switch for each repository and a question for each pull request
  (item 25), and the Apple push key (item 36). Item 45's open check wants a second Claude sign-in on a test copy,
  which you ruled out on 14 December, so that item does not ask for it.
- "Evidence" lines are for agents. Code is pinned to Harness commit `569075af9`. Counts are from Harness's own
  records on the evening of 18 December, for jobs created up to 18:55 UTC, and they move daily. A job still
  running keeps adding tokens: the 19.8 billion total read 19.84 at 20:40 UTC and 19.87 at 21:00.
- "Near:" lines say when an idea sits close to something you rejected, or decided earlier this autumn.
- Everything was read on this Mac. Since November a second Harness on the test Mac (the "home base") is being
  set up so scheduled jobs carry on while this Mac is closed. Five App Studio jobs have moved there, and the
  plan that moves more is open. A change to scheduled jobs helps a moved job only once the home base runs the
  same build. Items 11, 31 and 36 say where it touches them.

## Seven decisions for you

Each has a recommendation. Answer by number and letter. Decisions 2, 6 and 7 ask for more of something you said a
cautious yes to on 10 October ("yes±", low-risk questions first) for agents' own questions, shown as "Decision
applied, tell me if wrong": Harness goes ahead where the step can be undone, and tells you. You gave the same yes
on 6 December to Harness moving a small quiet job to a cheaper model by itself, with one click to put it back
(December's Decision 10). As then, anything that changes scope, spends money, deletes data or touches shared
resources still waits for you.

**Your answer (21 December 2026):** you approved the whole list on its review page with the comment "all
approved", and picked no option on any decision. That is recorded here as the recommended first option (a), for
all seven. To change one, answer by its number and letter.

1. **Loops.** On 6 December you chose to hide the loop switch, keep loops reachable through `/goal`, send "keep
   going on this plan" to the Plan Queue and build no more loop features (December's Decision 2). `/goal` starts
   Harness's own loop by a decision record of 27 June that lists you as decider. Your new brief asks for really
   powerful loops. (a) Reopen them as goals that the Plan Queue runs (items 26 to 30): each round lands once it
   passes review, as a plan's steps do. `/goal` then starts a goal on the queue, and reaches the old loop only in
   a folder the queue cannot take. The old loop screens stay frozen. Recommended. (b) Reopen the old loop engine
   as it is. (c) Leave December's decision: items 26 to 30 are dropped, all but item 27's list of the queue's own
   automatic decisions, and so are the goal parts of items 2, 33, 34, 37, 39 and 41.
2. **Learning without asking.** May Harness write and apply lessons by itself, with an Undo, in place of the
   approval list? Most lessons tell a worker what to do. Item 3's tell the reviewer which kinds of finding this
   repository has shown it accepts, so they make the reviewer raise less. (a) Yes: apply, record, show on a "What
   Harness learned" page with Undo. A lesson reaches a session as labelled advice, as the loop engine's own
   lessons already do, so July's rule that nothing Harness writes becomes a trusted instruction without you still
   holds. Recommended: the approval list has produced seven lessons in its life, all about shell commands that
   failed. (b) Keep approving each one.
3. **Harness changing its own instructions.** May the weekly improver (item 5) change the instructions Harness
   gives workers and reviewers? Those instructions are part of Harness's code, so each change is a commit on main
   that Harness starts by itself, and it takes effect when Harness is next rebuilt and restarted. July's rule is
   that nothing Harness writes for itself becomes a trusted instruction without you, and a yes here would be the
   first exception to it. A yes also lets Harness give itself that one kind of work (since November only you hand
   it work; Decision 4) and land it without your asking each time (your standing rule on commits; Decision 6). (a)
   Yes, only after the change wins on past jobs it was not tuned on. It lands through the queue like any other
   change to the code, reviewed, and under the written rules every prompt change already follows. One click queues
   its reverse, and Harness queues the reverse itself if the first 20 jobs after it takes effect do worse.
   Recommended. (b) It proposes, you approve. (c) No.
4. **Which plans the queue may start by itself.** A new plan is an untracked file you have not read yet. Since
   November only you hand work to Harness. On 4 December you moved that release into Linear for spare-time tickets
   ("that's where we approve things"): you or Jim move a ticket to "Ready for Harness", and Harness asks nothing
   more. Plan files are not in Linear yet. (a) Plans you have released once: in a chat you say "go" to a plan or a
   batch, as "keep going" on a dropped plan file already does for one plan. When this repository's work moves to
   Linear, as your November plan has it, the release moves there with it, so there are never two. Live checks
   already start by themselves. Recommended. (b) Every plan file as soon as it appears; that would end the
   November rule. (c) None: runs stay started by hand.
5. **What nobody uses.** Workflows last ran on 21 October, campaigns never, webhooks have no routes, and six
   learning tables are empty. The chat channel's last message was 22 July; all 115 were on Discord, and WhatsApp
   has never carried one. Two open live checks still wait on you for that channel: a ten-minute sitting with the
   Discord bot, and a WhatsApp pairing. On 9 December the queue recorded your answer, one of twenty recorded
   within three minutes, that you would do the pairing when asked, with an agreed test account. On 18 December
   another live check's file recorded your ruling that no Discord or WhatsApp test account will be made. For
   webhooks your recorded answers say keep: on 6 July you said to wire them up, not delete them, and on 13 July
   you chose them as the way a ticket starts work, which was built and passed its live check. Tickets now reach
   Harness by it asking Linear instead, because an outside service needs a public web address to reach a webhook
   on this Mac. (a) Take it off the screen now, all but webhooks: the two cards on the Learning database page that
   read the empty tables, and the Discord & WhatsApp page with its Settings tab (the Observations page left the
   menu in October, and Campaigns and Workflows in December). After 60 more unused days remove the code behind
   them, and Workflows' and observation memory's with it; Campaigns' code runs on the old loop engine and stays
   while that does. Close the two chat-channel checks as "won't complete". The rest of the Learning database page
   stays: sessions use its stores every day. Webhooks stay, as you chose in July. Recommended. (b) The same, but
   leave the Discord & WhatsApp page and tab until the two checks are run or you close them. (c) The first option,
   and webhooks too: their panel comes off the Automations page now and their code goes after 60 more unused days.
   That reverses your two July answers. (d) Keep everything.
6. **Archiving closed documents.** Today the rule is that you approve each batch, and 28 are due now. The tool
   built for it in October moves the files and leaves the commit to you, as your standing rule asks: nothing is
   committed unless you ask. A queue landing is a commit you have already handed over, and since 9 December a
   live-check job's landing also carries the live-test register's closed entries to its archive (December's M3).
   (a) Harness archives closed documents when the tool says they are due and makes that commit on this Mac's main
   branch itself, outside any landing: a new exception to that rule. It tells you afterwards, and git can put any
   of them back. Recommended. (b) Keep approving.
7. **A free check on an existing scheduled job.** Harness can skip a scheduled job's model turn when a free check
   finds nothing changed. December's rule is that only you, or an agent you ask, may put such a check on a job,
   and no job has one. On 6 December (December's Decision 10) you let Harness move a small quiet job to a cheaper
   model by itself after ten quiet runs, shown once with one click to put it back, and were told that the timing
   of your jobs stays yours. A check that Harness switches on goes one step past that: when nothing has changed,
   the model does not start at the set time. (a) Harness may switch one on by itself, once the check has run
   silently beside the job for at least ten runs and flagged every run in which the job had something to report;
   it tells you once, with Undo. A check that needs a command is still only offered. Recommended. (b) Harness
   writes the check and offers it once; you switch it on. (c) Leave December's rule.

## A. Learns from its own work

### 1. Reviewer findings become the next worker's checklist (M)
- **Today:** since 1 December, 354 of 583 jobs failed their first check (61%); a reviewer's own first verdict
  was a fail for 315 of 582 (54%). Of 1,605 check rounds, 1,143 failed: 1,008 on a reviewer's findings and 135
  on Harness's own tests before a reviewer started. Since 4 December the 275 jobs that had a second check round
  or more used 16.0 of the queue's 19.8 billion tokens (about four fifths). Each finding is stored with its
  kind, severity, file and evidence. Inside a job the next reviewer is shown the earlier rounds. Across jobs,
  the page's "Queue health" summary counts findings and that is all: no later job's worker or reviewer is shown
  one, and the Plan Queue's code never touches the lessons store.
- **Change:** the reviewer adds a two or three word "kind of fault" to each finding. Harness counts kinds per
  repository and gives every new worker the five most common for that repository, each with one real example,
  as "reviewers here most often fail work for these". A kind leaves the list when it stops appearing. Count by
  kind of fault, not by file: a researcher's count found only three files that recur across eight or more jobs.
- **Learned from:** storybloq has an optional lesson-capture stage, switched off in its own coding recipe, that
  runs when a session's work is complete: the agent strengthens a matching lesson or creates one from that
  session's review findings. Harness's own loop engine has done the same since July, for loops only (item 2).
  Cursor's Bugbot turns review feedback into rules and drops a rule that keeps drawing negative feedback;
  Cursor says its resolution rate went from 52% at launch to "nearing 80%" by April 2026, without separating
  the rules from its other changes.
- **Near:** December's S6 (built on 10 December) cut the queue's instructions and lowered the ceilings of
  October's size test for them. Items 1 to 3 each add a few lines, which that test will count. October's Phase 3
  (Step 15, in the code since 7 November) took the notes Harness looks up off every message it writes itself,
  queue prompts included, because none of those messages needed them. Items 1 and 2 do put lines on a worker's
  first prompt, and they are a different thing: a short capped list written from checked outcomes, not a search
  result for each message.
- **Adds a step for you?** No.
- **Evidence:** `loop-mode.db` `plan_queue_verdicts` (`at`, `round`, `verdict`, `findings_json`) and
  `plan_queue_items` (`tokens`, `created_at`). First checks are counted as the first verdict per job, because
  `round` starts again at a handover or a Resume (`scripts/queue-coder-outcomes-report.mjs:156`).
  `src/main/plan-queue/plan-queue-verification.ts:143-157` (Harness's own failed checks are stored as a failed
  round), `:198-218` (earlier rounds go to the same job's next reviewer);
  `src/main/plan-queue/plan-queue-health.ts:48,81-101` is the only code that reads findings across jobs;
  `rg -l -i lesson src/main/plan-queue --glob '!*.spec.ts'` returns nothing; storybloq
  `src/autonomous/stages/lesson-capture.ts:5-19,112-115`, `src/autonomous/recipes/coding.json:5,12`;
  cursor.com/blog/bugbot-learning; `claude_dec-todo.md:600-607`;
  `docs/plans/2026-12-06-dec-11-leaner-sessions-honest-numbers_plan_completed.md:5-6,463` (S6 is its Step 7:
  commit `27496d55e` of 10 December, which lowered the ceilings in `src/main/context/prompt-budgets.spec.ts`);
  `docs/plans/2026-10-10-oct-phase3-calm-screen_plan.md:270-281,3749-3752`;
  `src/main/instance/instance-input-contexts.ts:116-124` (commit `ab5a879db`, 7 November; the plan's own tick line
  names a later commit that holds none of this step).

### 2. One list of lessons that writes itself, retires itself and reaches workers, chats and goals (M; Decision 2)
- **Today:** no session has been given a lesson. Harness has the pieces and they do not meet:
  - a lessons store with an approval list in front of it (the "Memory review" page). It keeps each lesson
    with its project and never shows one project's lessons in another. Seven lessons have ever been approved,
    all on 15 November and all about shell commands that failed;
  - a scan of old sessions for commands that failed and were then put right. It runs only when its button is
    pressed, and every result waits for your approval;
  - since July, a part of the loop engine that writes a lesson from a failed review without asking, strengthens
    a matching lesson instead of adding a second, and counts a lesson's uses. The Plan Queue has nothing like it;
  - two paths that hand lessons to a session. Approved lessons go only to loops, and no loop has run since
    23 September. Every new chat is given the repository's lessons file, but nothing writes that file and the
    only one is an empty template;
  - six tables meant to hold what Harness observes and learns, with no rows. Two of them belong to observation
    memory, which you switched off on 20 October "until it earns its place".
- **Change:** move the loop engine's capture to the Plan Queue's reviews, and keep one list per repository in
  Harness's own records (nothing is written into the repository itself), with these rules:
  - written only from outcomes someone else checked: a job that landed after review, a reviewer's finding, a
    finding the next review dropped after the worker disputed it (item 3), or a correction you typed (reading what
    you typed would be new);
  - applied at once and shown, as labelled advice, to queue workers, chats and goals alike, and item 3's lessons
    to the queue's reviewer;
  - each lesson counts how often it was shown and whether those jobs passed first time;
  - a hard cap (say 30 per repository); nothing unattended may delete or rewrite, only archive;
  - never captured: environment failures, one-off stories and "tool X is broken" claims, which harden into
    refusals.
- **Learned from:** openclaw made "apply at once" the default for what the agent learns (a change keeps the
  previous version and can be undone) and kept review as an optional mode. On 17 December it also removed its
  nightly "Dreaming" memory job; its notes say audits found most automatically captured memories were restated
  instructions, noise and feedback loops. Hermes has the "do not capture" list, never deletes a learned skill in
  the background, and archives unused ones after 30 days. The Ratchet paper (May 2026) retires a learned item
  only after about 100 uses with a clearly negative score; retiring quickly did worse than learning nothing.
- **Near:** October's Decision 9 switched observation memory off when only 20 of its 8,670 notes had ever been
  used. This list is built the other way round: a hard cap, each lesson written from a checked outcome, and each
  one counted in use. December's S3 (built) gives scheduled jobs no lessons, and that stays. July's plan built the
  approval list under two rules: what Harness writes for itself is advice until you promote it, and nothing is
  promoted to a trusted instruction automatically. Both stay. A lesson here is shown as labelled advice, the way
  the loop engine already shows its own, and what goes is the approval click before it is shown at all. The
  setting that states the rule, "Gate agent-written memories from instructions", is on and nothing reads it (item
  42).
- **Adds a step for you?** No; it removes the approval click. Undo is item 8.
- **Evidence:** `src/main/orchestration/loop-coordinator.ts:1133` (the only reader of approved lessons; the code's
  own comment at `src/main/memory/governed-proposal-service.ts:299-306` calls it "the one existing injection
  path"); `src/main/orchestration/loop-review-lesson-capture.ts:1-22` and
  `src/main/orchestration/loop-review-lesson-capture-wiring.ts:60-87`, called at
  `src/main/orchestration/loop-coordinator.ts:3659`; `src/main/memory/lesson-store.ts:70-126`;
  `src/main/orchestration/loop-lesson-use-credit.ts:1-27`; `src/main/learning/correction-miner.ts:1-28`;
  `src/main/learning/learning-scan-service.ts:1-16`; `src/main/memory/governed-proposal-service.ts:410-416`;
  `src/main/instance/instance-system-prompt.ts:180-181,320-341` (every new top-level session except a scheduled
  job is given `.aio/lessons.md`; the exception is December's S3, `claude_dec-todo.md:560-563`);
  `src/main/memory/project-story-convention.ts:101` (the writer, which has no caller); the one `.aio/lessons.md`
  under the work folder is a 219-byte template, and five log files hold no "Injected project lessons" line;
  `rlm.db`: `governed_proposals` 7 rows, all `rule` and `approved`, with titles such as `zsh::wrongpath`;
  `observations`, `reflections`, `outcomes`, `insights`, `patterns`, `experiences` 0 rows; openclaw
  `docs/tools/skill-workshop.md:13-15,126-150,388-394`, commit `c2aa033e5be`,
  `docs/concepts/memory-architecture.md:93-97`; hermes-agent `agent/background_review.py:598-599`,
  `agent/curator.py:43`; arxiv.org/abs/2605.22148;
  `docs/plans/2026-10-20-oct2-decisions-for-james_completed.md:86-92`;
  `src/main/observation/observation-runtime.ts:20` (the setting is off; `observations` and `reflections` are that
  feature's tables); `src/main/memory/lesson-store.ts:35,204-209` (lessons by project);
  `src/renderer/app/shared/control-surface/control-surface.registry.ts:86`;
  `docs/plans/2026-07-30-sibling-audit-round2_plan_completed.md:5-6,268-269,486-487`;
  `src/main/orchestration/loop-prior-context.ts:1-15,66-78` (a loop is shown lessons inside a block marked
  advisory); `src/shared/types/settings-metadata-runtime.ts:416-421`, `src/shared/types/settings-defaults.ts:241`
  and `src/main/memory/retrieval-eval/memory-instruction-gate.ts:29-55` (the two functions the setting is meant to
  drive are named in no other file but their own test).

### 3. Tell the reviewer what this repository accepts (S; its last part M, under Decision 2)
- **Today:** for failing checks the reviewer has a "did this change cause it?" test: Harness re-runs a failing
  check on the starting commit, and only a failure that also fails there may be set aside. On a small change it is
  also told not to audit code the change does not touch. For its own findings that test exists in two places,
  neither in the queue's own wording. The old loop engine's reviewer marks a problem that was there before the
  change, and Harness checks the mark against the change before the finding drops to a follow-up (October's B3,
  built for loops only; item 21). And the review skill the queue's reviewer is told to apply reads only the
  change. Since 4 December reviewers raised about 650 serious findings of the kind "needs a person" and about 190
  of the kind "environment", and "land anyway" was authorised for 28 jobs. Each finding is stored with an id made
  from its wording and file, so Harness can tell when the same wording comes back. A finding the reviewer words
  differently gets a new id: of the 2,264 findings in a failed round that another failed round followed, 47 came
  back under the same one (2%). Of the worker's reply to each round, the first 500 characters of its last message
  are kept. Since November a worker is told it may say, with evidence, that a finding is wrong in two cases only:
  when the same finding has failed twice, and when nothing changed since the failed check. So nothing records, for
  one finding, whether it was fixed or disputed and then dropped.
- **Change:** put the test Codex gives its reviewer into the queue reviewer's own instructions: flag an issue only
  if it matters, is discrete, was introduced by this change, can be shown from the code, and the author would fix
  it. For "introduced by this change", bring the loop reviewer's rule across with Harness's own check of it, so it
  does not rest on the reviewer's word (item 21 says where such a finding then goes). Then record, with no
  question to you, which findings were contested (the worker disputed it and the next review dropped it). Today's
  records cannot say, so two small things come first: the worker's report after a fix round marks each finding as
  fixed or disputed, and findings are matched between rounds by item 1's kind of fault and file, not by the id.
  Whether the ordinary fix instruction should also invite a dispute is a prompt change, to be tested like any
  other (item 4). A kind of fault (item 1's label) raised five times or more and contested 60% of the time becomes
  a lesson for the reviewer in item 2's list: "this repository accepts X", with those numbers. Like every lesson
  there it is labelled advice, so the reviewer may still raise the finding, and it never covers a critical one.
- **Learned from:** Codex's bundled `review-agent` skill; storybloq's five-and-60% rule.
- **Near:** on 20 October you set such a bar once yourself, for one plan's review: it passes with no behaviour
  bug, no slow pattern on outside data and nothing the plan requires missing, and wording, comments and other low
  findings become follow-ups that do not block. Its second half has been the queue's rule since 26 November
  (October's follow-up 4c, built as that plan recommended: when a review has any, only critical and high findings
  go back to the worker, and the rest are shown to you and hold nothing up). Its first half, the short list of
  what does fail a review, is in no prompt. Being your own rule, it can go into the reviewer's instructions with
  the five-part test, as a first statement of what this repository accepts. A lesson of this sort makes the
  reviewer raise less, and you have kept one change of that kind for yourself: on 5 November, asked whether late
  minor findings should stop blocking, you chose to count them for two weeks and decide with numbers, and that
  decision is still owed (item 21). So these lessons follow your answer to Decision 2, and nothing switches them
  on separately. Writing one into the reviewer's instructions proper would be a change for item 5's improver to
  test, under Decision 3.
- **Adds a step for you?** Not under Decision 2 (a). Under (b) each "this repository accepts" lesson waits on the
  approval list.
- **Evidence:** `src/main/plan-queue/plan-queue-gate-receipts.ts:26,232-251` (`also-failing-on-base`);
  `src/main/plan-queue/plan-queue-prompts.ts:487,505,547`;
  `src/main/plan-queue/plan-queue-verdict-prompts.ts:8-13`; `plan_queue_item_events` reason
  `land-anyway-authorised`; codex `codex-rs/skills/src/assets/samples/review-agent/SKILL.md:28-36,50-55`;
  storybloq `src/autonomous/stages/lesson-capture.ts:51-71`;
  `docs/plans/2026-10-10-oct-phase1-token-levers_plan.md:3889-3892` ("bounded bar" appears nowhere under `src` or
  `packages`); `src/main/plan-queue/plan-queue-prompts.ts:307-316` and
  `src/shared/types/plan-queue-finding-triage.ts:3-16` (only critical and high findings go back to the worker);
  `docs/plans/2026-10-11-oct-followups_plan_completed.md:6,18-32,202-210,1331-1337` (choice 6 (c): recommended,
  and not among your answers of 8 November); commit `6426f8862` (26 November); `claude_oct-todo.md:552-560` (B3)
  and `docs/plans/2026-10-10-oct-phase2-loops-converge_plan_completed.md:2418-2424` (step 9g, loop reviewer only);
  `src/main/orchestration/loop-fresh-eyes-reviewer.ts:190` (commit `06201b4b0`, 15 October) and
  `src/main/orchestration/fresh-eyes-blocking.ts:42-50`; `src/main/plan-queue/plan-queue-prompts.ts:514` and
  `src/main/cli/adapters/codex/codex-required-skills.ts:36,114-124` (the review skill, which lives outside the
  repository: `~/.agents/skills/task-completion-gate/references/runbook.md:14`); `claude_oct-2-todo.md:302-306`
  (L7); `src/main/plan-queue/plan-queue-progress.ts:58-65,75,129-146`;
  `src/main/plan-queue/plan-queue-verification.ts:51-60`; `src/main/plan-queue/plan-queue-earlier-rounds.ts:1-10`;
  `plan_queue_verdicts.findings_json` (2,993 findings in verdicts from 4 December to the pin, each with an `id`;
  over the 758 pairs of failed rounds that follow one another in a job, 47 of the first round's 2,264 findings
  have the same `id` in the next); `src/main/plan-queue/plan-queue-history-store.ts:94,500` and
  `src/main/plan-queue/plan-queue-item-flow.ts:507` (500 characters of the worker's last message);
  `src/main/plan-queue/plan-queue-prompts.ts:327-341` (the ordinary fix instruction: "fix every finding");
  `plan_queue_item_events` (since 4 December about 1,900 with reason `worker-claim` and 5 with
  `stuck-on-same-finding`); `docs/plans/2026-11-05-plan-queue-reliability_plan.md:126-132,632-635`.

### 4. A replay set of real mistakes (M)
- **Today:** Harness has two replay tools. One was built to compare models: it takes tasks from past commits, with
  hidden tests, and runs them under eight model set-ups (its thirteenth round is dated 4 December). The other was
  built in November for the judge that answers "shall I carry on?": it replays your real stops against the judging
  prompt and scores it on a set held back from tuning, which is how the local model was turned down for that job.
  Neither reads the queue's failed jobs, and no queue prompt or instruction file has been tested either way, so
  those are judged by feel. The queue stores the starting commit, the model, every verdict and where the plan is,
  but not the plan's text as it stood, so a case has to be saved at the moment a job fails.
- **Change:** when a job fails review or is set aside for a new kind of fault, save it as a case (the plan's text,
  the starting commit, the check that failed, the verdict). Keep one or two per kind, about 20 to start. An
  ordinary scheduled job, woken by a free check only when a queue prompt, a model choice or an instruction file
  has changed, has the model-comparison runner replay the set and reports only what got worse. Include ordinary
  jobs as controls, so a fix that over-corrects is caught. The same set can run a job with and without one block
  of instructions, which shows whether that block earns its place.
- **Learned from:** t3code's `evals` ("Add the case before the fix. It must fail on the old text and pass on the
  new text", controls, compare against a baseline on the same model). pi runs each case in a "with" and a
  "without" container. oh-my-codex runs six fixed tasks across four model set-ups in about 12 minutes.
- **Near:** not "Past incidents become tests" in your November reliability plan (still open; December plan 03 Step
  6 carries it). That replays ten faults in the queue's own machinery against pretend providers, as ordinary tests
  of code. This replays failed jobs against real models, to test prompts, instructions and model choices. It is an
  ordinary scheduled job and not spare-time work: by your choice of 3 and 4 December, spare allowance runs only
  tickets that you or Jim have approved in Linear, and that design left repeating chores as ordinary scheduled
  jobs.
- **Adds a step for you?** No. It lands nothing. A replay uses the queue's own worker and reviewer on the
  subscription allowance, so what it spends counts against the week like any scheduled job's. The runner's two
  paid judges, which you approved in the autumn inside a spending ceiling, are left out; a paid run would still be
  yours to approve.
- **Evidence:** `benchmarks/plan-execute-ab/README.md:1-6,126-143` and
  `benchmarks/plan-execute-ab/mine-tasks.ts:11-26` (the replay runner; its `evidence/round13` folder is dated 4
  December and its last commit 9 December); `plan_queue_items` (`document_path`, `base_commit`, `worker_model`,
  `verdict_json`); `plan_queue_verdicts.document_sha256` (a fingerprint of the plan, not its text);
  `claude_dec-todo.md:364`; `rg -l "plan_queue_items|loop-mode\.db|plan_queue_verdicts" benchmarks` finds nothing;
  t3code `evals/README.md:26-46`; pi `packages/evals/README.md:9,82-95`; oh-my-codex `ASTRA_EVAL_RESULTS.md:1-22`;
  `docs/plans/2026-11-05-plan-queue-reliability_plan.md:715-718`;
  `docs/plans/2026-12-06-dec-03-close-out-october_plan.md:143-151`;
  `docs/plans/2026-12-03-spare-weekly-usage_spec_completed.md:11-13,44-46,176-178,181`;
  `docs/plans/2026-12-04-spare-time-linear-approval_spec_completed.md:8-11`;
  `src/main/spare-usage/spare-usage-service.ts:1-6`; `scripts/session-watcher/replay.ts:1-5` (first commit
  `234b7e405`, 15 November), run as `npm run bench:session-watcher` (`package.json:44`);
  `docs/plans/2026-11-14-session-watcher_plan_completed.md:17-19,182-185,317-318,557-578`;
  `docs/plans/2026-10-14-local-model-plan-execute-ab_plan_completed.md:9,320-323,326` (the two paid judges, the
  ceiling and the go-ahead for the full run).

### 5. A weekly improver for Harness's own instructions (L; Decision 3; needs item 4)
- **Today:** Harness has carried a prompt-testing engine since January (weighted variants, recorded outcomes, a
  winner picked automatically) and a prompt enhancer beside it. Nothing uses either: no screen calls them, no
  other part of Harness asks them for anything, and the two tables the engine keeps its trials in are empty. Its
  pages were listed as never reachable in a July dead-code audit and are gone. Item 4's "Today" says how a prompt
  change is judged now.
- **Change:** once a week, as an ordinary scheduled job (item 4's "Near" says why), one session reads the full
  records of finished jobs and the replay set, changes one named prompt, and scores the change on past jobs it was
  not allowed to tune on or edit. A win is an edit to that prompt in Harness's code. It has to pass what every
  prompt change already passes: seven written rules, the first of which deletes any sentence the model would not
  miss, and a test that fails when a prompt outgrows its size ceiling. It lands through the queue with a one-line
  "what, why, how to undo", and takes effect when Harness is next rebuilt and restarted, as any landed change
  does. The line is shown on item 8's page (on "Memory review" as it stands, if Decision 2 goes the other way),
  with a button that queues the reverse. If the first 20 jobs after that do worse, Harness lands the reverse the
  same way.
- **Learned from:** GitHub's Copilot Automations (28 October 2026) learn from outcomes such as accepted review
  comments and merged pull requests. GitHub's own example is a weekly improvement job, and each change it
  proposes comes to the user for review before it is applied. The Meta-Harness paper (March 2026) had a coding
  agent improve a harness from past attempts: given full records it scored 50.0, given scores only 34.6, on the
  one task tested.
- **Near:** not the rejected "manager agent". It works on finished jobs and supervises nothing that is running.
  July's rule (item 2's "Near") is that nothing Harness writes for itself becomes a trusted instruction without
  you. Decision 3 asks for the first exception to it: a change to a prompt that has won on past jobs it was not
  tuned on. Scoring on held-back cases is not new to Harness: November's carry-on judge was scored that way before
  it was switched on (item 4's "Today"). The written rules and the size test for prompts are October's T11, built
  on 16 November; the improver's change is held to them like anyone's.
- **Adds a step for you?** Not under Decision 3 (a). Under (b), each proposed change waits for you on the approval
  list Harness already has, as a new kind of entry.
- **Evidence:** blog.github.com/changelog/2026-10-28-copilot-automations-now-learn-from-outcomes-and-self-improve;
  arxiv.org/abs/2603.28052 (Table 3); `docs/decisions/rejected/privacy-and-architecture.md:23-28`;
  `src/main/learning/ab-testing.ts:1-9,169-170,183-184` (first commit `241acf38c`, 20 January) and
  `src/main/learning/prompt-enhancer.ts:1-10` (first commit `b69ad5fd3`, 19 January), used only by
  `src/main/ipc/learning-ipc-handler.ts:51-52,310,412`; a search of `src/renderer` and `apps/mobile/src` at the
  pin finds no caller of the engine, and `learningEnhancePrompt` only in its own wrapper
  (`src/renderer/app/core/services/ipc/memory-ipc.service.ts:247-249`); `rlm.db` `patterns` and `outcomes` 0 rows;
  `docs/_archive/plans/completed/dead-code-audit-fix-plan-2026-07-06_completed.md:62`;
  `packages/contracts/src/schemas/knowledge.schemas.ts:167` (the approval list takes four kinds of entry);
  `docs/prompt-engineering-house-style.md:3-15` and `src/main/context/prompt-budgets.spec.ts:71-76` (October's
  T11, `claude_oct-2-todo.md:583,595-602`; commit `bc93f6120`, 16 November); `AGENTS.md` ("Prompt changes must
  follow `docs/prompt-engineering-house-style.md`"); the queue's prompts are code
  (`src/main/plan-queue/plan-queue-prompts.ts`).

### 6. Measure the reviewer, and every new check, against what happened later (M)
- **Today:** the Plan Queue page's "Queue health" summary counts what happens up to the landing: first checks
  passed, passes that did not land, findings raised late, tests that fail across jobs. None of it looks past the
  landing. No count exists of passes that later proved wrong (a revert, a fix-up commit, a defect filed against
  the same files) or of fails that proved needless. Two older checks already have a record-only setting. The old
  loop engine's final audit (since June) can be off, record only or block. It blocked from its first day (35 runs,
  1 July to 3 September) and was set back to record only on 4 September by a change to its starting value (item
  27's "Near"); the 9 runs since had it there. The context-evidence check (since July) saves a tool's result
  outside the chat and, set to block, fails a Harness tool call whose result it cannot save. It has the same three
  settings for each provider and starts off; it can block for Codex today and is off for the other six providers.
  Neither move had a rule for when. Twice this autumn a rule was shipped to record first and be decided later, and
  both stalled. October's "same finding three times" stop went in as record-only "for a week" on 4 November and
  was still only recording six weeks later, when you ruled on it. November's count of late minor findings was to
  be decided after two weeks and is still owed (item 21).
- **Change:** a nightly job with no model looks at each landing from the last 60 days and tallies both, per
  reviewer model; one line in the morning view (item 31). Every new automatic check that can block then starts on
  that same record-only setting: for a set number of jobs it only records what it would have blocked. At that
  number Harness keeps or drops it on the record and tells you which, so a record-only period ends by itself,
  which neither older check's does. This is how "stop building safeguards" gets enforced by evidence.
- **Learned from:** Claude Code's `/eval-builder` tests its code review on your past pull requests. Devin's
  Autoapprover gained a per-rule shadow mode on 2 December 2026 (verdicts are posted without approving).
- **Near:** December's rule 5 is "Every trial ends by itself": a trial there comes with a dated job that runs the
  report and applies a rule written beforehand (plans 02 and 12 are built that way). December had already counted
  stalls like the two above, the first of them by name. This item puts every new check that can block under the
  same rule, counted in jobs instead of dates. December also looked once, by hand, at passes given beside a
  failing check: 14, of which 13 were failures already on main. It did not look past the landing.
- **Adds a step for you?** No.
- **Evidence:** `packages/contracts/src/schemas/plan-queue.schemas.ts:405-436` (every measure the summary holds);
  `src/main/plan-queue/plan-queue-health.ts:1-12`; `src/main/plan-queue/plan-queue-checker-health.ts:1-5`;
  `rg -i shadow src/main/plan-queue` finds nothing relevant; `src/shared/types/loop-audit.types.ts:1-2,12-15`
  (first commit `76ba63c46`, 30 June, which started loops on block; commit `bff2dad98`, 4 September, changed that
  starting value to record only), read at `src/main/orchestration/loop-coordinator.ts:1658,1679`;
  `loop_runs.config_json` `$.audit.finalAuditMode` (`gate` 35, from 1 July to 3 September; `observe` 9, from 5 to
  23 September; absent 97); `src/main/core/config/settings-control-policy.ts:114-115` (first commit `c7e0ebabd`,
  15 July), `src/main/context/output-persistence.ts:170`,
  `src/main/mcp/orchestrator-tool-evidence-wrapper.ts:24-29,71-101`, `src/shared/types/settings-defaults.ts:21-28`
  (off for every provider by default) and `settings.json` `contextEvidenceModeByProvider` (Codex `enforce`, the
  other six `off`); claude-code `CHANGELOG.md:325`; docs.devin.ai/release-notes/2026;
  `src/main/plan-queue/plan-queue-progress.ts:78-82` (commit `08f011789`, 4 November; still `false` at the pin);
  `docs/plans/2026-10-20-oct2-phaseC-queue-that-finishes_plan.md:382-384`;
  `docs/plans/2026-11-05-plan-queue-reliability_plan.md:126-132`; `claude_dec-todo.md:66,888,1191`;
  `docs/plans/2026-12-06-dec-02-close-the-trials_plan_completed.md:5-8,17-18,34-36`;
  `docs/plans/2026-12-06-dec-12-measure-first_plan_completed.md:14`.

### 7. A table of cost per landed job (S)
- **Today:** the Plan Queue page already shows, on each run's row, what the run spent and the average cost of a
  merged job, and each job's row shows its own spend (October's K3, in the code since November). Three
  command-line reports work out cost or tokens per landed job: one for runs you name, one by helper-trial group
  (the trial you set the measure for on 20 October, since closed) and one for a single maker's models. Since
  November every queue turn is also recorded with its job, role, round and model: about 4,000 turns for 622 jobs
  since 4 December. Nothing puts these together across runs, or splits them by model, kind or size: the "Queue
  health" summary counts landings, rounds and waiting, not tokens. Harness is also meant to choose a helper's
  model from past results, and the three tables it would read are empty.
- **Change:** one table on the Costs page, built from that per-turn record: landed share, rounds and tokens per
  landed job, by model, by kind (plan or live check), by size, and by whether the job was moved to the stronger
  model, with the worker's and the reviewer's share of each. It sits beside the page's "Spend by purpose" panel,
  which gives the Plan Queue one total. Items 19 and 20 start from it. No automatic choosing of models from past
  results yet: a December 2026 benchmark put the best such chooser only just above the best single model (0.878
  against 0.854).
- **Adds a step for you?** No.
- **Evidence:** `scripts/queue-coder-outcomes-report.mjs:113-153` (`npm run audit:queue-coder-outcomes`,
  `package.json:68`); `src/renderer/app/features/plan-queue/components/plan-queue-spend-label.ts:11-18`, shown at
  `src/renderer/app/features/plan-queue/components/plan-queue-run-list.component.html:35` and
  `src/renderer/app/features/plan-queue/components/plan-queue-item-list.component.html:13` (the wording arrived in
  commit `08f011789`, 4 November); `claude_oct-2-todo.md:1009-1011` (K3);
  `src/main/plan-queue/plan-queue-spend.ts:14-30` and `src/main/plan-queue/plan-queue-migrations.ts:29-37`;
  `plan_queue_spend` (4,024 rows for 622 jobs in 231 runs since 4 December, across six models; roles worker,
  verifier and triage); `scripts/codex-helper-trial-report.mjs:1107-1112,1183-1187`
  (`npm run audit:codex-helpers`, `package.json:70`),
  `docs/plans/2026-10-20-oct2-decisions-for-james_completed.md:110-115` and
  `docs/plans/2026-10-20-oct2-phaseA-safety-and-truth_livetest.md:83` (the trial is closed);
  `scripts/queue-mimo-spend-report.mjs:94-106` (`package.json:66`);
  `src/renderer/app/features/cost/cost-page.component.html:97-106,246` and
  `src/shared/types/spend-purpose-labels.ts:3`; `packages/contracts/src/schemas/plan-queue.schemas.ts:405-436` (no
  token measure); `src/main/instance/instance-orchestration.ts:854-866,989-996`;
  `src/main/routing/route-task.ts:14-16`; `src/main/persistence/rlm/rlm-learning.ts:35,114,167`; `rlm.db`
  `outcomes`, `patterns`, `experiences` 0 rows; `plan_queue_items` (`worker_model`, `stepped_up_at`, `tokens`,
  `round`, `state`); arxiv.org/abs/2612.10245.

### 8. A "What Harness learned" page with Undo (S)
- **Today:** two pages come close. "Memory review" is the approval list for lessons: a waiting lesson shows the
  session it came from and how often it was seen again, a "Decided history" lists each decided lesson with who
  decided, when and why, and each waiting lesson is also a card on the Work board. The page has no way to take a
  decision back. The "Project notes" tab lists each saved note (item 10) with where it came from, "Shown N times",
  a "Suggested for removal" list and "Remove note" with a five-second Undo. (The Memory Browser also has a
  "Learned Patterns" panel, fed by a separate memory store that this list does not build on.)
- **Change:** under Decision 2 (a), "Memory review" becomes this page. It keeps its history and adds the lessons
  Harness applied without asking, the job each came from, how often each was shown and what happened, with Undo
  and Archive. No lesson waits for approval then, so the Work board's cards for waiting lessons stop. Under
  Decision 3 (a) or (b) the page also lists each change the improver landed, with the button that queues its
  reverse (item 5); under Decision 3 (b) its proposed changes wait for you on this page. One folded line in the
  morning view: "Learned 3 things (Undo)".
- **Learned from:** Hermes ("learning made visible", a list of what was learned with remove); openclaw (a
  "Learned" row with Undo, and a History tab that restores any earlier version).
- **Near:** October kept "Remove note" as a permanent delete, because a hidden state for notes needed a
  database change. A lesson already has a retired state, so Archive here needs none.
- **Adds a step for you?** No. Looking is optional.
- **Evidence:** hermes-agent `agent/learning_graph.py:1-7`; openclaw `docs/tools/skill-workshop.md:82-124`;
  `src/renderer/app/shared/control-surface/control-surface.registry.ts:86`;
  `src/renderer/app/features/knowledge/wake-management.component.ts:97-112,118,190-202`;
  `src/main/memory/lesson-store.ts:18`;
  `src/renderer/app/features/memory-review/memory-review-page.component.ts:45-47,84-128,192-213` (commit
  `afab2e1e3`, 31 July); `src/main/memory/governed-proposal-service.ts:236,350` (approve and reject are its only
  decisions); `src/renderer/app/features/workboard/workboard-projection.ts:163-180` and
  `src/shared/attention/needs-you.ts:8`; `src/renderer/app/features/memory/memory-page.component.ts:114-127` and
  `src/main/memory/unified-controller.ts:1295`;
  `docs/plans/2026-10-10-oct-phase5-later_plan.md:257-260,2306-2307`.

### 9. Each missing thing is asked for once (M)
- **Today:** when a job reports that something is missing, Harness opens a repair. 51 repairs had been opened by 3
  December and 251 by 18 December, under 246 different names. Eight are resolved, 187 were cancelled, 41 are
  waiting, and 11 have sat at "checking" for between 10 hours and 9 days. By their names, about seventy are about
  a sign-in or a test account, and none of those is resolved. The same missing thing is filed again under a new
  name: on 7 December three repairs asked for Claude to be signed in again on the test Mac, under three names. A
  repair joins an earlier one only when its job gives the same name. Four things already hold such gaps, and the
  code that opens a repair reads none of them:
  - the live-check files themselves. Since 11 December a worker that cannot run a check writes "Needs you", the
    date and what is missing on a line under it, and about 235 such lines now stand in 48 files. The nightly run
    reads them: it leaves out a file in which every open check waits for you or for an open defect, and it leaves
    a file alone for a week after its job stopped for setup or for you (item 20's "Near");
  - the "Live checks that need you" list on the Plan Queue page, with a row for each check that only you can do.
    December's Q3 made it the one place for those checks. Plan 05 Steps 3 and 4 (not started) fill it from the
    live-check files and give each row a "Done, check it again" button, and plan 09 Step 4 (not started) folds it
    into "Needs your answer";
  - a register of sign-ins. Each computer that takes sessions reports which Claude, Codex and Copilot accounts are
    signed in or missing, and for Claude which have expired or are about to. Codex and Copilot give no end date:
    the Codex check reads its sign-in file (that it is there, and what kind of sign-in it names) and never asks
    whether the sign-in still works, so by the code a Codex sign-in that has lapsed would still read as signed in.
    A repair loop that signs an AI tool in again by itself was built in December from your November sign-in plan.
    It acts only for an account with your one standing approval (six Claude accounts have it; the Codex and
    Copilot accounts do not) and only on a computer where that sign-in route is switched on. Its live checks are
    open;
  - your own rulings. Since 13 December you have closed checks as "won't complete" (not passed, and not to be run
    or asked for again) rather than supply what they need, such as a second Claude account signed in to a test
    copy. Those rulings are sentences at the top of about fifteen live-check files. Two more files hold six single
    lines of 18 December inside a check: two drop part of a check ("dropped, not passed") and four accept the
    evidence there is in place of a pass. Four other lines of that day, in those two files and a third, are a yes
    (to closing five stored loops, and to a test copy on this Mac) and refuse nothing. A ruling reaches only the
    files it was written into: the account-move check of item 45 needs the same second Claude sign-in, and its
    file still asked you for it on 17 and 18 December.
- **Change:** no new list. Before it opens a repair, Harness looks for the same missing thing in what it already
  holds: an open repair, a "Needs you" line under the check, a row on "Live checks that need you", the sign-in
  register or one of your rulings. The tool a job reports a gap with shows it what is already listed for that
  computer, so it picks an entry instead of making up a name. A match joins the entry and opens no repair. On the
  list, rows that wait for the same thing on the same computer become one row (for example a Linear sign-in inside
  a test copy of the app, which three repairs asked for under three names), and the row that would unblock most
  checks comes first. Beside "Done, check it again" a row gets a second answer, "won't have", which closes every
  check that needs it and stops it being opened or asked for again under any name. Your December rulings that
  refused a thing are the first of those (a second Claude sign-in on a test copy, a Discord or WhatsApp test
  account); a line that accepted other evidence for one check, or said yes to something, is not one. A gap that is
  an AI tool's sign-in goes to the register and its repair; where the register cannot see it, as with a Codex
  sign-in that has lapsed, the job's report stands.
- **Near:** October's Phase 3 chose one needs-you list and turned down a second panel. This keeps to that: it
  changes what goes on the list December's Q3 chose and adds none, so it comes after plan 05 Steps 3 and 4.
  December's N5 closes a repair when its job lands; this stops the duplicates being opened. Plan 05 Step 1 (built
  on 17 and 18 December, not yet on main) writes a "Needs setup" line under each check that lacks a tool and holds
  that check for seven days; a gap written there is matched the same way. On 15 November you chose one standing
  approval per account to cover all its sign-ins; this adds none of its own. Stops made by Harness's own browser
  guards on a web page are December's N7 (plan 06 Steps 8 to 11, not started), not rows here. The queue already
  remembers your answer to a question for a document that has not changed ("Already decided", since November), one
  document at a time; "won't have" is the same memory across files. The launcher that starts a test copy already
  knows which AI tools each test computer has installed, and says so when none has the ones a check needs; that
  covers installation, not sign-in, and a gap for a missing tool can be matched against it too.
- **Adds a step for you?** No. Many separate stops become one row each, on a list you already have.
- **Evidence:** `loop-mode.db` `plan_queue_capability_repairs` (`state`, `record_json` `$.gap.capabilityKey`,
  `$.gap.classification`: human-authority 110, capability 77, setup 36, human-input 28; 72 repairs, under 70
  names, contain sign, login, account, auth, credential, token or oauth; `claude-signin-test-mac`,
  `claude-test-mac-signin` and `test-mac-claude-sign-in` were opened on 7 December, and
  `linear-sign-in-in-test-copy`, `linear-sign-in-in-dev-copy` and `linear-oauth-sign-in-dev-copy` on 7 and 8
  December); `src/renderer/app/features/plan-queue/plan-queue-page.component.html:95-105` and
  `src/renderer/app/core/state/plan-queue.store.ts:108-132` (the list, filled from the entries of live-check
  verdicts classed `real`); `claude_dec-todo.md:398,404` (Q3);
  `docs/plans/2026-12-06-dec-05-live-checks-by-themselves_plan.md:15,131-176`;
  `docs/plans/2026-12-06-dec-09-queue-page-settings-frame_plan.md:5,52,238`;
  `docs/plans/2026-10-10-oct-phase3-calm-screen_plan.md:170-186`; `claude_dec-todo.md:226`;
  `docs/plans/2026-12-06-dec-05-live-checks-by-themselves_plan.md` (Status block);
  `docs/plans/2026-11-15-codex-device-login-handoff_plan.md:5-14,143-159`;
  `src/worker-agent/worker-sign-ins.ts:1-9,71-86` ("Only Claude reports when its sign-in ends");
  `src/shared/types/worker-node.types.ts:302-324`;
  `src/main/providers/account-pool/provider-account-binding-service.ts:5-14,326-328,335-374` (the end date is set
  only by the Claude check; the Codex check reads that `auth.json` is there and names a kind of sign-in, which in
  an added account's own folder must be `chatgpt`);
  `src/main/providers/account-pool/provider-sign-in-repair.ts:1-25` (first commit `bf636334f`, 1 December),
  started at `src/main/app/late-runtime-initialization-steps.ts:361`; no file matching
  `src/main/plan-queue/plan-queue-capability-*.ts` names it; `settings.json` `providerAccountProfiles` and
  `copilotAccountProfiles` (`signInApprovedAt` is set on six of seven Claude profiles, on no Codex profile and on
  neither Copilot profile; no account name was read); `src/shared/types/worker-node.types.ts:361-367` (each
  sign-in route is a switch a computer reports);
  `docs/plans/2026-11-15-codex-device-login-handoff_livetest.md:54,108`;
  `docs/plans/2026-11-14-livetest-existing-blockers_livetest.md:7,9`;
  `docs/plans/2026-11-14-livetest-capability-repair_livetest.md:3-14`;
  `docs/plans/2026-10-27-automation-account-rules_livetest.md:3-5`;
  `docs/plans/2026-10-10-oct-phase5-later_livetest_completed.md:893` (13 December); 15 files under `docs/plans`
  have both a "James's decision" heading and the words "won't complete", and no file under `src`, `scripts` or
  `packages` has those words; three more live-check files have no such heading and hold ten "James decided (18
  December 2026)" lines inside their checks:
  `docs/plans/2026-10-10-oct-phase0-confirmed-fixes_livetest.md:103,115,152,220,227,240`,
  `docs/plans/2026-10-20-oct2-later_livetest.md:27` and
  `docs/plans/2026-11-06-offload-heavy-work_plan_livetest.md:72,104,195` (six close a check without its pass:
  lines 152 and 240 of the first say "dropped, not passed", and lines 103, 115 and 227 of the first and 195 of the
  last accept other evidence; line 220 of the first and line 27 of the second close five stored loops; lines 72
  and 104 of the last allow a test copy on this Mac);
  `docs/plans/2026-10-17-claude-signout-failover-and-hardened-login_livetest.md:9` (the 14 December ruling in
  general words) and `docs/plans/2026-11-12-usage-burn-followups_livetest.md:14-18,103-108,489` (item 45's check
  still asking on 17 and 18 December); `src/main/plan-queue/plan-queue-capability-store.ts:102-110` (a repair is
  matched by the name the job gave, with its repository, platform and provider); no file matching
  `src/main/plan-queue/plan-queue-capability-*.ts` reads `needJames` or the register;
  `docs/plans/2026-11-29-browser-gateway-autonomy-blockers_spec.md:3-6`, taken up by December's N7
  (`claude_dec-todo.md:265-267`) and
  `docs/plans/2026-12-06-dec-06-questions-errors-blockers_plan.md:5-6,203,225,307,322`;
  `src/main/plan-queue/plan-queue-prompts.ts:264-269` and
  `src/main/plan-queue/plan-queue-nightly-selection.ts:1-8,78-100` (commit `de54ddd73`, 11 December), called at
  `src/main/plan-queue/plan-queue-run-create.ts:152-155`; a count on 19 December of lines beginning
  `> Needs you (` in the live-check files under `docs` (235 lines in 48 files, the earliest dated 11 December); no
  file matching `src/main/plan-queue/plan-queue-capability-*.ts` reads those lines;
  `src/main/plan-queue/plan-queue-triage-memory.ts:1-6` (first commit `08f011789`, 4 November);
  `scripts/remote-checks/dev-app.js:43-45,74-77`.

### 10. Hints: stop copying the instruction files (S)
- **Today:** 2,628 saved hints (the "Project notes" a new chat is given) hold only 258 different texts. The
  "Project notes" tab prints both numbers on its first line and keeps the copies under a "Hidden" tab. The most
  common is a generated "Tech stack" line (278 copies), then lines of the instruction file copied 228 times each,
  which every session is already given. Of 1,277 hints written since 18 November, 853 are for queue job folders
  that are deleted afterwards. None came from anything Harness learned.
- **Change:** stop turning instruction files into hints; keep hints for each repository, not for each folder; and,
  once item 2 exists, fill the block from its lessons.
- **Near:** December's S4 stops showing a hint after 30 days, and the "Project notes" tab already suggests notes
  for removal (never shown in 60 days, or their source file changed). Both deal with old notes. October's K8.2
  (built 23 October) tidied the page: it hides duplicate copies, prints "N notes, M different" and stops a removed
  note being written again. The copies are still written, and that is what this item stops.
- **Adds a step for you?** No.
- **Evidence:** `rlm.db` `wake_hints` (`content`, `room`, `source_reflection_id`, `created_at`);
  `src/main/memory/codebase-miner.ts:590-616`;
  `src/renderer/app/features/knowledge/wake-management.component.ts:98-99`;
  `src/main/memory/memory-removal-suggestions.ts:1-5`; `claude_oct-2-todo.md:1084` (K8.2) and
  `docs/plans/2026-10-20-oct2-housekeeping_plan_completed.md:117-119` (commit `6afb32a52`, 23 October);
  `src/renderer/app/features/knowledge/wake-management.component.ts:157-166`;
  `src/shared/types/wake-hint-summary.ts:8-28`; `src/main/memory/codebase-miner.ts:602`;
  `src/main/instance/instance-system-prompt.ts:179-181,387` (hints go to a top-level session that is not a
  scheduled job).

## B. Runs by itself

### 11. The queue starts plans and live checks by itself, with no model (L; Decision 4)
- **Today:** of the 227 runs of plans since 4 December, 165 were started from the Plan Queue page or by a chat
  told to start them, and none by a schedule. Two prompts exist to paste into a chat for exactly that; one says
  "The queue cannot make one plan wait for another, so this session starts them in waves". Since 9 December there
  is also a way with no model: a plan or live-check file dropped on a chat and sent with "keep going" starts a
  queue run for that one file at once. No run has been started that way yet. Harness already starts two kinds of
  run by itself, with no model: repair runs (the other 62 of the 227, each allowed by the chat that started the
  run it came from), and, built this month, a run for a ready Linear ticket when an account's weekly allowance is
  about to reset (one so far, cancelled). Only two scheduled jobs can start a run, and both do it by waking a
  model: the nightly live-check start, and a check on whether one plan is ready to queue. That check is set for
  every three hours and ran 70 times from 4 to 18 December; Harness slowed it to every twelve hours on 13 December
  because it kept finding nothing. A run that fails or finds something sets it back to every three hours, as one
  that failed on a usage limit did on 19 December, and three quiet runs in a row bring the twelve hours back.
- **Change:** extend the starter Harness already has, still with no model: when no run of plans is active and
  released plans are waiting, start one, and put the result in the morning view, not in a chat. The release
  extends the gesture Harness already has: where "keep going" on one dropped plan starts a run at once, a released
  plan waits its turn while a run is active, and a batch can be released together. A released plan is started
  once: if its job is set aside it goes to the Set aside list like any other, and the queue does not start it
  again by itself. (A start of several plans already leaves out one whose last two attempts stopped the same way
  for a reason that is not its own code, and that has not changed since.) A built-in "start a queue run" action
  replaces the nightly model turn, so starting the night's live checks costs nothing and cannot be lost to a model
  fault. One thing follows: a run with no chat behind it has nobody to give the go-ahead for repairs, so until
  December's Decision 7 drops that go-ahead, a job in such a run that reports a missing tool stays set aside.
- **Learned from:** agent-orchestrator's routines hand a scheduled run's whole result on to be acted on;
  openclaw folded its separate "heartbeat" monitor into ordinary scheduled jobs.
- **Near:** not the rejected "manager agent": a plain scheduler, which is what jean kept when it deleted its
  coordinator. December's Q3 keeps live checks to one run each night, or each week if its seven-run report sends
  it there (item 20), and that stays: only the way that run is started changes. It runs in this Mac's Harness, so
  it starts nothing while this Mac is closed or away. Queue runs on the always-on home base were left in November
  to a later spec, which first has to settle how landed work comes back to this Mac. Since November only you hand
  work to Harness, because any AI session could mark a ticket as yours. On 4 December you changed that for
  spare-time tickets: you or Jim release one by moving it to "Ready for Harness" in Linear, with no confirm in
  Harness ("that's where we approve things"), and the guard is that the team is private and holds only you and the
  people you named. Decision 4 (a) is the November rule for plan files, which are not in Linear yet: the release
  is yours to give, in a chat, and is never a line in the plan, which agents write. When this repository's work
  moves to Linear (the last phase of your November plan, approved, not started), the release moves there with it.
  December's list left "start runs" out of what the Set aside agent may do when Harness starts it by itself. This
  is not that: no agent decides anything here, and the scheduler starts only what you released.
- **Adds a step for you?** No new one: under Decision 4 (a), one "go" for a plan or a batch replaces the pasted
  prompt.
- **Evidence:** `plan_queue_runs` (`kind`, `status`, `started_at`, `parent_instance_id`: set on all 227, and none
  is an `instance_id` in `rlm.db` `automation_runs`; `config_json` `$.capabilityRepairId` is set on 62);
  `src/main/plan-queue/plan-queue-capability-launch.ts:39-80`; `src/main/spare-usage/spare-usage-service.ts:1-17`
  and `src/main/plan-queue/plan-queue-spare-time-run.ts:1-4` (one run, 12 December, cancelled); `rlm.db`
  `automations` (`action_json` naming `plan_queue_start`: two rows), `automation_monitor_state`
  (`interval_multiplier` 4 on the plan-ready job at the pin; its run of 03:20 UTC on 19 December failed, which set
  it to 1, where it still was at 09:30 UTC: `src/main/automations/automation-monitor.ts:40-45,56-59`);
  `docs/plans/2026-12-08-run-december-plans_prompt.md:13`;
  `docs/plans/2026-12-16-work-through-open-plans-and-livetests_prompt.md`;
  `src/shared/types/automation.types.ts:181`; `src/main/automations/automation-system-action-dispatch.ts:20-62`;
  `claude_dec-todo.md:1071`; `docs/specs/2026-11-13-keep-working-while-mac-away_spec_planned.md:156-160`;
  `docs/plans/2026-11-14-keep-working-while-mac-away_plan.md:5-8,484-487`;
  `docs/plans/2026-11-03-plan-queue-autonomy-and-linear_plan.md:140-145,300-301,1711-1714`;
  `docs/plans/2026-12-04-spare-time-linear-approval_spec_completed.md:8-9,16-18,22-29`;
  `src/main/plan-queue/linear/linear-team-checks.ts:36`; `claude_dec-todo.md:393-394,984,1100`;
  `docs/plans/2026-12-06-dec-01-queue-keeps-going_plan.md:10,19`;
  `src/renderer/app/features/instance-detail/keep-going-plan.ts:5-8,63-92`, called at
  `src/renderer/app/features/instance-detail/input-panel.component.ts:1512` (commit `42ad2bfa9`, 9 December; the
  run's file pattern begins `**/`, and none of the 732 rows of `plan_queue_runs` has one);
  `src/main/plan-queue/plan-queue-document-memory.ts:13-31`, used at
  `src/main/plan-queue/plan-queue-markdown-source.ts:115-117`; `claude_dec-todo.md:1176`.

### 12. Plans can say "needs X first" (S)
- **Today:** Linear tickets can wait for one another, and so can the steps inside one plan. Plan files cannot, so
  the order between plans is kept by hand. The December plans already write it in words ("Needs December plan 01
  on main first: its Step 13 before Step 3") and the queue's code does not read it. A model does: when a run is
  started by a pattern, the queue's readiness check is shown each plan's first 40 lines, and since 4 October it
  has been told that an unfinished dependency is no reason to stop and to find the part a worker can safely do
  now. It has no way to say "wait", and a run that names its plans skips the check (147 of the 227 plan runs since
  4 December).
- **Change:** one line in a plan's Status block that the queue reads. The job waits, its row says "waiting for X",
  and it starts when X lands. Within one priority, the job that unblocks the most goes first. For a plan that
  carries the line, this replaces the 4 October instruction to start on whatever part is safe.
- **Learned from:** storybloq ranks work by what it unblocks; agent-orchestrator shows "Waiting on base PR".
- **Near:** the last phase of your November Plan Queue plan (approved on 4 November, not started) turns this
  repository's open plans into Linear tickets. Once a repository has moved, its tickets do the waiting; this line
  is for plan files until then. The 4 October instruction came from the plan you authorised that day to stop the
  readiness check asking you about dependencies. Waiting for X asks you nothing either, so that is kept.
- **Adds a step for you?** No.
- **Evidence:** `packages/contracts/src/schemas/plan-queue.schemas.ts:29`; the search
  `rg "dependsOn|depends-on|starts-after|blockedBy" src/main/plan-queue` hits only Linear, ticket, routing and
  account files; storybloq `src/core/recommend.ts:46,346`; agent-orchestrator
  `backend/pkg/contract/kanban.go:331`; `docs/plans/2026-12-06-dec-05-live-checks-by-themselves_plan.md` (Status
  block); `docs/plans/2026-11-03-plan-queue-autonomy-and-linear_plan.md:217-220,1711-1757`;
  `claude_dec-todo.md:902`; `src/main/plan-queue/plan-queue-prompts.ts:190,586,599` (commit `3d05e250e`, 4
  October), `src/main/plan-queue/plan-queue-plan-extract.ts:7,52-54` and
  `src/main/plan-queue/plan-queue-triage.ts:155-157`;
  `docs/plans/2026-10-04-plan-queue-autonomous-decisions_plan_completed.md:3,15,23`;
  `src/main/plan-queue/plan-queue-run-create.ts:184-185` and `src/main/plan-queue/plan-queue-run-start.ts:71-72`
  (a run that names its documents queues them with no readiness check); `plan_queue_runs` (kind `plans` since 4
  December: 227, of which 147 have no `*` in `$.glob`).

### 13. A run that ended on a connection error is failed and retried, not "succeeded" (S)
- **Today:** 25 of the 602 scheduled runs marked "succeeded" since 4 December have "Can't reach the API server" as
  their result. Harness does hold a scheduled run while the network is down, but only for about ten minutes
  (sixteen at the longest in the logs), and then it starts the run anyway. The logs reach back to 15 December, so
  they cover 19 of the 25, and 16 of those 19 were started that way with the network still down. On 17 December
  one of them was the nightly live-check start: held at 23:00 Istanbul time, started ten minutes later with no
  network, and ended three minutes after that with the error. So that night's run never started and nothing said
  so. (Checks still landed that day, from a run a chat had started the evening before.) The Plan Queue recognises
  these replies. Scheduled jobs do not. A finished scheduled run counts as failed in three cases: it returned no
  result and no text at all (an October rule, built as written), it could not report its result, or its whole
  final reply is a provider's usage-limit notice. A connection error is none of the three, and an error message is
  text.
- **Change:** two parts. A run whose wait for the network runs out is no longer started without one. What happens
  next follows the setting each job already has for a scheduled time it could not keep. A job set to "run once"
  stays held and starts when the network is back; the hold ends at the job's next scheduled time, or after a day
  for a one-time job, and the job then says it did not run. A job set to skip or notify is not started late: it is
  recorded as missed, with the reason. The nightly live-check start is set to skip (December's Q3), so a night
  with no network is skipped and said so, and never starts into the day. And scheduled jobs use the queue's
  detector, so a run that loses its connection part-way counts as failed. It joins the class of failure Harness
  already keeps for a refusal that says nothing about the job: retried within the job's own limit, and not counted
  towards switching the job off.
- **Near:** December's N6 (plan 06 Steps 14 and 15, not started) retries a chat twice after a dropped connection
  and is "for chats only (no queue, scheduled or helper sessions)". This is the scheduled-job half. The 15
  November note behind N6 asks for "No new automatic retry without a reproduced case"; the 25 recorded runs are
  that case. A hold ends at the job's next scheduled time (a day for a one-time job), so it stays inside
  December's rule that every automatic retry is bounded. Only jobs set to "run once" start late: December's Q6
  made that the default for new jobs, 25 of the 38 live jobs are set to skip or notify, and Q3 set the nightly
  live-check job to skip so that it "does not start when the Mac wakes in the morning". A run made while Harness's
  work is paused is already held and started when the pause ends, whatever the setting; this leaves that as it is.
  October's other rule for scheduled runs, "Never decide failure from prose", is kept: the queue's detector reads
  the label Claude Code puts on a reply it wrote itself, not the words. (Harness already makes one exception to
  that rule: a final reply that is nothing but a usage-limit notice is recognised by its wording.) The queue's
  detector is itself new: its plan was merged on 17 December without a reviewer's pass, and independent
  verification is its next step, so this part should follow that.
- **Adds a step for you?** No.
- **Evidence:** `rlm.db` `automation_runs` (`status='succeeded'` and `output_summary` like `API Error%` or
  `%ENOTFOUND%`: 25 rows, 1 on 6 December, 5 on 12, 9 on 16 and 10 on 17);
  `src/main/runtime/network-readiness.ts:27-28,102-123` (the wait gives up after ten minutes);
  `src/main/automations/automation-network-gate.ts:72-104` (the run is then started whatever the answer);
  `logs/app.log.1` and `logs/app.log.3`, as the files were numbered on 18 and 19 December (they rotate; the logs
  begin at 14:39 UTC on 15 December; 20 lines "Dispatching deferred automation run", every one with
  `networkReady: false` and `waitedMs` between 600,003 and 986,816; 16 of the 20 are runs among the 25, and three
  of the 19 runs of 16 and 17 December have no such line; run `685ea36a` was held at 20:00:00 UTC on 17 December,
  started at 20:10:00 and ended at 20:13:24); `loop-mode.db` `plan_queue_runs` (no `livetests` run started on 17
  December); `src/main/cli/adapters/claude-api-error-reply.ts:1-9,24-28`, used at
  `src/main/plan-queue/plan-queue-instance-tracker.ts:57,494` and nowhere under `src/main/automations`;
  `src/main/automations/automation-run-failure-class.ts:11-16,21-50` (the `wait` class), used at
  `src/main/automations/automation-store-outcome-ops.ts:62-64`;
  `docs/plans/2026-12-16-plan-queue-usage-and-network-waits_plan.md:5,15`; `claude_dec-todo.md:63,238-263,1095`;
  `docs/plans/2026-12-06-dec-06-questions-errors-blockers_plan.md:5-6,69,373,389`;
  `docs/plans/2026-11-15-stops-after-an-error_spec.md:8,12-14,27-28`;
  `docs/plans/2026-10-20-oct2-phaseC-queue-that-finishes_plan.md:518-520`;
  `src/main/automations/automation-runner-reconcile.ts:26-30` (the three cases);
  `src/main/automations/catch-up-coordinator.ts:61-77` (only `runOnce` starts a late run);
  `src/shared/types/settings-defaults.ts:147`; `claude_dec-todo.md:393-394,447`; `rlm.db` `automations` (38
  enabled and active: 13 `runOnce`, 25 `skip` or `notify`, four of the 38 one-time; "Nightly live checks" is
  `skip`); `src/main/cli/final-output-provider-limit.ts:8-22,128-138` (the usage-limit notice, recognised by its
  wording).

### 14. Events and "watch" triggers for scheduled jobs (M)
- **Today:** every scheduled job starts by the clock: all 52 are set that way, and all of the roughly 2,600 runs
  on record were started by it. Besides the clock, a job can be started by hand ("Run now"), by an incoming web
  hook (built in July; it listens on this Mac only, so an outside service needs a public web address to reach it,
  and no route is set up) and, for Harness's own resume jobs, when a usage limit lifts. A trigger for "an event
  inside Harness" is named in the code and nothing fires it. So a scheduled job that waits for something to happen
  does it by a model looking again every few hours. For chats Harness already does some of this. The chat that
  started a queue run is woken once, when the run ends: your choice of 20 October, after a wake-up for every
  finished job had cost about 5.3 billion tokens in ten days. A session that stops while waiting on something
  Harness cannot see is checked on a lengthening timer, which you approved on 6 November. A job's free check
  already remembers what it saw last time (item 15), and it runs only when the job itself starts.
- **Change:** two more ways to start a job. First, "when this happens in Harness": a queue job landed or was set
  aside, a run finished, a session ended. Second, a "watch": the job's own check also runs by itself every minute
  or so between clock times, and wakes the model only when something changed; plus "when this command finishes".
  An event starts a small job of its own and never the chat that started the run, and events of one kind that
  arrive close together start one run, not one each.
- **Learned from:** openclaw (jobs that fire when a watched command exits, and trigger scripts that carry up to
  16 KB of state between checks); agent-orchestrator (an agent sets "wake me on this event" or "unless this
  happens by then" before it stops); Amp (12 October 2026: the agent that opened a pull request subscribes to
  its comments, reviews and checks).
- **Near:** the rejected "openclaw goals engine", whose reason was that event triggers need a public web address.
  These need none: the events are Harness's own, or a script on this Mac. A check that is a command can be set
  only by you, on the Automations page (your October choice, built), and a watch or a "when this command finishes"
  trigger keeps that rule. This is not a return to what you stopped on 20 October, when every finished queue job
  woke the chat that started the run with its whole history. It also has to stay clear of the rejected "hourly
  wake budgets", turned down because no storm of events had been measured: the queue lands dozens of jobs a day,
  so "a queue job landed" is the first trigger here that could make one, which is why starts are grouped. The
  rejected "delegation completion delivered only as notes" is to be reopened once a scheduler wakes an
  orchestrator when work needs it; "a session ended" as a trigger would be that scheduler, and this list does not
  reopen it.
- **Adds a step for you?** No new one: a command to watch is typed by you on the Automations page, as a check
  command is today.
- **Evidence:** `src/shared/types/automation.types.ts:4,7,54-62`; the search
  `rg -n "orchestrationEvent" src/main --glob '!*.spec.ts'` finds no code that fires one;
  `src/main/webhooks/webhook-server.ts:77,229`; `src/main/ipc/handlers/automation-handlers.ts:144` ("Run now");
  `src/main/automations/index.ts:87-102` (a lifted usage limit); `rlm.db` `automation_runs` by `trigger`
  (scheduled 2,567, catchUp 56), `automations.trigger_json` (`schedule` for all 52), `webhook_routes` 0 rows;
  openclaw `docs/automation/cron-jobs/schedules.md:14-24`, `src/cron/trigger-script-result.ts:12`;
  agent-orchestrator `backend/internal/domain/orchestrator_follow_up.go:66-72`; ampcode.com/news/github-listeners;
  `docs/decisions/rejected/ui-and-product-scope.md:55-59`; `src/main/automations/automation-pre-check.ts:1-15`;
  `src/main/automations/automation-pre-check-gate.ts:1-14`;
  `src/main/automations/automation-pre-check-guard.ts:65-72`;
  `docs/plans/2026-10-10-oct-phase1-token-levers_plan.md:154-160`;
  `src/main/plan-queue/plan-queue-messages.ts:1-10`;
  `docs/plans/2026-10-20-oct2-decisions-for-james_completed.md:70-74`; `claude_oct-2-todo.md:166,467-470`;
  `src/main/instance/instance-waiting-check-in.ts:10-16,36-41`, wired at
  `src/main/instance/instance-continuation-runtime.ts:37` (first commit `f15d20a2b`, 6 November);
  `docs/decisions/rejected/ui-and-product-scope.md:17`;
  `docs/decisions/rejected/context-and-loop-strategies.md:47-57`.

### 15. A scheduled job that only looks gets its check written for it (M; Decision 7)
- **Today:** Harness can run a free check before a scheduled job's model starts and skip the run when nothing has
  changed: a command since 7 November, a folder or a web page since 9 December. None of the 52 jobs has one. 470
  of the 602 successful runs since 4 December ended with nothing to tell you. December's other two levers are in
  use: the slow-down for quiet jobs is on for one job (the "is plan X ready" check, which ran every twelve hours
  from 13 December until a run failed on 19 December), and the move to a cheaper model has acted on two jobs, both
  since moved back. From ten quiet runs in a row the Automations page also shows a suggestion under a job that
  keeps its model (to try Sonnet at low effort, with a Dismiss button). By the records one job qualifies for it
  today, and none has been dismissed.
- **Change:** after five runs, Harness reviews a job's own runs once. If the job is "look, and act only when
  something changed", it writes the check. Under Decision 7 (a) the check first runs silently beside the job. Once
  it has flagged every run in which the job had something to report, over at least ten runs, Harness switches it
  on and says so once ("decision applied, tell me if wrong"). A check that needs a command is still only offered,
  on the Automations page, the one place a command may be set; the offer sits where that suggestion already does.
  If the job needs judgement, Harness tightens its instructions instead.
- **Learned from:** openclaw (16 December: a background review of each job after at least five runs offers
  "run this as a script" or better instructions, at most one review a day; nothing changes until you apply it).
- **Near:** this changes a December rule, which is why it is Decision 7. December's Q4 built these checks as
  something you, or an agent you ask, switch on: "Harness never adds one to an existing job by itself". The
  rejected "slow down every quiet job by default" was turned down because it would limit how often your jobs run
  without asking you, and a check that Harness switches on skips the model's turn in the same way. December's S7
  (a cheaper model for small quiet jobs) stands. You chose it on 6 December as December's Decision 10: Harness
  moves such a job by itself after ten quiet runs and shows it once, with one click to put it back. The same
  decision said the timing of your jobs stays yours, and that Harness neither offers nor switches on the
  slow-down. A check that Harness switches on is one step past both.
- **Adds a step for you?** Not under Decision 7 (a), except one click for a check that needs a command.
- **Evidence:** `src/shared/types/automation.types.ts:127-144,180`;
  `src/main/automations/automation-pre-check-gate.ts:1-14` (first commit `1fd4e5b95`, 7 November);
  `src/main/automations/automation-pre-check-guard.ts:1-15` (the folder and page kinds: commit `e2f69de60`, 9
  December); `rlm.db` `automations` (`action_json` `$.preCheck` is null for all 52), `automation_runs`
  (`outcome='quiet'`), `automation_monitor_state` (`interval_multiplier` 4 on one job at the pin, 1 on every job
  at 09:30 UTC on 19 December), `automation_model_moves` (2 rows, both `returned`);
  `claude_dec-todo.md:421,424,1031,1083-1088`;
  `src/renderer/app/features/automations/automation-run-presentation.ts:7-19` and
  `src/renderer/app/features/automations/automations-page.component.html:670-676` (the suggestion and its Dismiss
  button); `src/main/automations/automation-monitor.ts:23-39`; `automation_monitor_state` (`quiet_runs` was 10 or
  more on three jobs at the pin, and on two at 09:30 UTC on 19 December, after the plan-ready job's failed run set
  its count back to nothing; one of the two is on Sonnet at high effort and has not been moved;
  `model_hint_dismissed` is set on none); `docs/plans/2026-12-06-dec-07-scheduled-jobs_plan.md:107,279,1050-1052`;
  openclaw commit `41c84195ae2`, `src/cron/review/review.ts:25-27`;
  `docs/decisions/rejected/context-and-loop-strategies.md:65-70`.

### 16. A request for a helper waits its turn instead of being refused (S)
- **Today:** when the limit on sessions is reached (24 here), a request to start a helper is refused, and the
  limit counts every session Harness holds: working, idle or asleep. It happened six times while this list was
  researched. Harness has a working line for other kinds of work at a limit: since October, scheduled jobs,
  campaign steps and resumes after a usage limit wait in it and start when there is room. Helpers are the one kind
  it turns away, and at two limits: the session limit, and the Workload slider's own limit on helpers at its two
  lowest levels (not in force here; the slider is at 5). An idle helper that has done work is put to sleep after
  30 minutes, which does not free its place, and helpers are closed oldest first only when memory runs short. An
  older waiting line for helper requests also sits in the code, and nothing calls it.
- **Change:** hold the request in that working line, at both limits, and start it when a place frees, closing the
  longest-idle finished helper first if need be; tell the asking session "queued".
- **Near:** you were asked this on 24 October, as Decision 8 of the Workload slider's spec: a helper over the
  limit is "told to try again later, as today" (recommended for the first version, and what you authorised), or
  "waits in line until a slot frees up (more work; could follow later)". This is that second option, now that the
  refusals have been counted.
- **Adds a step for you?** No.
- **Evidence:** `src/main/instance/instance-orchestration.ts:269-280`;
  `src/main/instance/instance-state.ts:110-112`; `src/main/instance/instance-lifecycle.ts:2127` (a sleeping
  session stays in the count); `src/main/orchestration/task-manager.ts:32-33,244-283` (the unused waiting line);
  `src/shared/types/settings-defaults.ts:139-145`;
  `docs/_archive/plans/2026-10-24-pause-everything-and-workload_spec_completed.md:3,178-180,199,215-216`;
  `docs/plans/2026-10-24-pause-everything-and-workload_plan_completed.md:191-194`;
  `src/main/work-admission/work-admission.ts:127-131,143-147,151` (first commit `d21fdce4b`, 25 October), which a
  helper request passes first at `src/main/instance/instance-orchestration.ts:243-244`;
  `src/main/work-admission/workload-policy.ts:24-25`; `settings.json` (`workloadLevel` 5, `maxTotalInstances` 24,
  `autoTerminateIdleMinutes` 30); `src/shared/types/settings-metadata-core.ts:159-161`;
  `src/main/instance/lifecycle/idle-monitor.ts:398-404`, called at
  `src/main/instance/lifecycle/memory-pressure-monitor.ts:51-52`.

### 17. No second try after a job may already have written something (S)
- **Today:** a failed scheduled run is retried according to the kind of error alone. Only the retry after a
  restart checks whether the run had already started delivering. The record it checks is already kept for one kind
  of write: since November a run is marked when its session, or a helper under it, makes a connector request that
  may change something (a Microsoft 365 request that is not a read, or any call to a remote connector's tool). 27
  runs of five jobs carry the mark. None of the 74 runs of the inbox and reminder jobs since 4 December does, so
  in those runs they either changed nothing or wrote by a route the mark does not see. A second try is rare: 3 of
  the 679 runs since 4 December, and a scheduled job that runs a loop is never retried.
- **Change:** let the existing mark stop an ordinary retry too. Find how the inbox and reminder jobs write, and
  set the mark on that route as well. Where the mark cannot be complete, give an ordinary second try the sentence
  the retry after a restart already gets: "check what it already did before continuing". It matters for jobs that
  send or change things.
- **Learned from:** openclaw (18 December: "prevent scheduled agents from repeating writes after failure").
- **Near:** October's Phase C set this rule for the retry after a restart ("Never replay system actions or
  anything that already delivered", built). This applies it to every retry. The loop engine has had the same rule
  since July: a failed round that changed files is not run again. Its code records a lesson for this item: a
  record built from "files changed in the folder" blamed other sessions' files and ended healthy loops, so the
  mark here should stay tied to what the run's own session called.
- **Adds a step for you?** No.
- **Evidence:** `src/main/automations/automation-runner-terminal.ts:196-202`;
  `src/main/automations/automation-restart-retry.ts:8-16,36`; openclaw commit `c390dd219ee`;
  `docs/plans/2026-10-20-oct2-phaseC-queue-that-finishes_plan.md:512-517`;
  `src/main/automations/automation-run-facts.ts:25-28` and
  `src/main/automations/automation-delivery-audit.ts:5-26` (commit `08f011789`, 4 November), set from
  `src/main/graph/graph-client.ts:325`, `src/main/mcp/connector-rpc.ts:151-156` and
  `src/main/mcp/connector-agent-service.ts:154-156` (commit `b924458cf`, 13 December);
  `src/main/automations/automation-store-retry-ops.ts:74-77,207-210` (read only for a restart); `rlm.db`
  `automation_run_facts` (27 rows with `delivery_started_at`, five jobs, 14 November to 18 December; none among
  the 32 runs of jobs named for the inbox or the 42 of jobs named for reminders since 4 December) and
  `automation_runs` (679 since 4 December, 3 with `attempt` above 1);
  `src/main/orchestration/loop-invocation-attempt.ts:36,163-198` (first commit `3c53ca5f4`, 16 July);
  `src/main/automations/automation-loop-run.ts:20-25`.

### 18. Housekeeping that waits for a nod (S; Decision 6)
- **Today:** closed documents are archived only when you approve a batch. The tool that does it was built in
  October on your word ("We have FAR too many docs"). It moves the files and stops: it never commits, and prints
  the commit for you to run. Eleven batches, 118 documents in all, were archived between 4 and 15 December. The
  check says 28 are due now. No scheduled job or timer runs it: an agent that closes a plan does, and reports the
  result.
- **Change:** under Decision 6 (a), a built-in daily timer, like the one that clears scratch folders, runs the
  tool's own check and archives when it answers "due": 25 or more closed documents past the cutoff, or 35 days
  since the last batch. It makes that commit itself and says so in the morning view.
- **Near:** Harness already tidies two things by itself. Since 9 December a live-check job moves the live-test
  register's closed entries to its archive as it finishes, and the queue lands the move with the job (December's
  M3, listed for you then under "Changes made for you to things you own"; twelve landed jobs have changed the
  archive since). Since 23 October a built-in daily timer deletes scratch folders that nothing has changed for 14
  days, keeps any that hold unsaved code and tells you only about those; in the four days of logs it removed 523
  and kept 26. Neither makes a commit of its own, which is what Decision 6 asks you about.
- **Adds a step for you?** No. It removes one.
- **Evidence:** `AGENTS.md` ("report a `due` result so James can approve the next archive batch");
  `npm run check:docs-retire` on 18 December: "28 closed docs are past the 30-day cutoff"; no row of `rlm.db`
  `automations` mentions `docs-retire`, and nothing under `src/`, `apps/` or `packages/` does;
  `scripts/retire-docs.ts:1,194,283` (line 194 is the "due" test); `docs/_archive/INDEX.md` (eleven batches dated
  4 to 15 December, 118 documents, none committed by a queue landing);
  `docs/plans/2026-10-11-oct-followups_plan_completed.md:131-132,167,376,646-647,664-666`; `AGENTS.md` ("Never
  commit or push unless the user explicitly asks"); `claude_dec-todo.md:913,997,1011`;
  `src/main/plan-queue/plan-queue-prompts.ts:288-289` (commit `52ef71b86`, 9 December) and the twelve later
  commits to `docs/plans/livetest-remediation-register-archive-2026.md`, all queue landings;
  `src/main/storage/scratch-sweep-scheduler.ts:13-14,34-40,82-91` (commit `68a187c3f`, 23 October), started at
  `src/main/app/late-runtime-initialization-steps.ts:362`; `settings.json` (`scratchRetentionDays` 14);
  `logs/app.log*` (sweeps at 00:19 UTC on 16 to 19 December: 96, 133, 212 and 82 removed, 26 kept each day).

## C. The Plan Queue

### 19. Split or re-plan after two misses, before the stronger model (M)
- **Today:** 95 of the 592 jobs started since 4 December (one in six) were moved to the stronger model. They used
  about 11 of the 19.8 billion tokens (55%). By late on 18 December, 61 of them had landed, at 98 million tokens
  each on average; 31 had been set aside (105 million each), nine of them since discarded; three had not ended,
  two of them above 600 million. A landed job that was never moved averaged 18.6 million. Two things already act
  on repeated failure: after the same finding fails twice the worker is told to step back and find the cause, and
  a job that changed nothing since its last failed check is set aside.
- **Change:** after a second failed round, the next step is a different shape, not the same job on a bigger model:
  re-plan it from the reviewer's findings, or split it into two smaller jobs. The stronger model stays as the
  step after that. Item 7's table shows whether it pays.
- **Learned from:** oh-my-opencode-slim: "After two misses from a lane, change the boundary or the specialist
  instead of sending a longer version of the same prompt", and step back and re-plan when a pass runs to about
  twice its expected effort.
- **Near:** December plan 04 Step 4 (not yet built) makes the stronger model the default at the round limit for
  every run; this figure is worth reading before that step is built. December's M2 chose to delete the unused
  "same finding three times" stop, and on 18 December you chose "Pause the affected job after three repeats"
  instead. That pause is built on a branch by a job that is itself set aside, so it is not on main yet. This item
  acts one round earlier and has to fit with that pause. A plan too big for one job already runs as one job per
  step (October's Decision 7); the split here is of one job that keeps failing.
- **Adds a step for you?** No.
- **Evidence:** `plan_queue_items` (started means `tokens` above 0; moved means `stepped_up_at` up to 18:55 UTC,
  and one more job was moved at 20:48; `state` and `tokens` as read at 21:00 UTC; nine of the 31 `parked` jobs had
  `discarded_at` set by then, from 9 to 17 December); `src/main/plan-queue/plan-queue-verification.ts:57-60`;
  `src/main/plan-queue/plan-queue-progress.ts:82,103-124`; `claude_dec-todo.md:888`;
  `docs/plans/2026-10-20-oct2-phaseC-queue-that-finishes_livetest.md:241-242`; job `fd7e6526`, which builds the
  pause, has been set aside at its round limit since 15:10 UTC on 18 December (`plan_queue_items`), and no job has
  ever been set aside as `stuck-on-same-finding`;
  `docs/plans/2026-12-06-dec-03-close-out-october_plan.md:5-6,47,70-72`; oh-my-opencode-slim
  `src/skills/deepwork/SKILL.md:72,76`; `docs/plans/2026-12-06-dec-04-jobs-pick-themselves-up_plan.md:115`;
  `src/main/plan-queue/plan-queue-sections.ts:2`;
  `docs/plans/2026-10-20-oct2-decisions-for-james_completed.md:76-80`.

### 20. Live checks that reach every file (M)
- **Today:** live checks used 9.3 of the 19.8 billion tokens (47%). Each night from 11 to 15 December the run
  listed 112 to 150 files, landed 7 to 15, and cut off 53 to 81 at its end time. The same 46 files were cut off on
  all five nights, and 45 of those never started on any of them: each night begins again at the top of the same
  list. Each night the run also listed again 27 to 48 files that were already decided. The stop time has moved as
  well. The run starts at 21:00 Oslo time, the job's own zone, but Harness works out the 01:30 stop on the clock
  of the running app. The runs of 11 and 12 December were cut off at 00:30 UTC, which is 01:30 in Oslo. The
  nightly runs since 13 December have been cut off at 23:30 UTC, an hour earlier, so each has had about three and
  a half hours, not the four and a half Q3 set. By the code, a Harness restarted on this Mac's present Istanbul
  time would stop the run at 22:30 UTC, after two and a half.
- **Change:** start each night where the last one stopped; do not create rows for files already decided; work out
  the stop time in the job's own time zone, as the start already is; put the "not reached" count, which the Plan
  Queue page and the run's closing note already give, in the morning view.
- **Near:** December's Q3 chose the night hours, and they stay. Q3 also said the files a run did not reach go
  first the next time, and plan 01 Step 15 (built) assumed the fixed order of the list would do that. The records
  show it does not, so this is a fix to that step. Q3 also set a report after the first seven nightly runs, with a
  rule: if fewer than a third of the files the run went through had a check pass or a defect filed, the run drops
  to once a week and you are told once. The seventh run ended on 18 December, so that report is due; it is an open
  box in plan 01's live-check file, and no scheduled job runs it. By the run's own result lines, 31 of the 62
  files it went through had one or the other, so on that count it stays nightly. This item keeps the rule. The
  nightly run already leaves three kinds of file out without making a row for them: every open check waits for you
  or for an open defect; its last nightly job was set aside for setup or for you within a week; or that job found
  nothing new to run. Files already decided would be a fourth. The register holds one open defect in the same
  selection, LT-1388 of 17 December: a file with every box ticked is taken again each night while a check still
  needs you. Plan 05's remaining steps (a file closes itself; the needs-you list is read from the files) are
  separate and still to build. One October box still waits on you: Phase C planned a weekly live-check run on the
  Windows PC, and its live-check file asks whether the nightly run stands in for it. Items 11 and 20 build on the
  nightly run.
- **Adds a step for you?** No.
- **Evidence:** `plan_queue_items` joined to `plan_queue_runs` (`kind='livetests'`); `detail` beginning
  `Run cancelled by the end time` (328 rows, 90 files, 46 of them on five nights; 313 rows with no tokens) or
  `Already decided`; `claude_dec-todo.md:394-395`; `docs/plans/2026-12-06-dec-01-queue-keeps-going_plan.md:442`;
  `src/main/plan-queue/plan-queue-run-start.ts:47-48`; `src/shared/utils/plan-queue-item-outcome.ts:1-6`;
  `src/main/plan-queue/plan-queue-messages.ts:159-161`;
  `docs/plans/2026-10-20-oct2-phaseC-queue-that-finishes_plan.md:26,595-596`;
  `docs/plans/2026-10-20-oct2-phaseC-queue-that-finishes_livetest.md:290-297`;
  `src/main/plan-queue/plan-queue-run-window.ts:17-31`, used at
  `src/main/plan-queue/plan-queue-tool-operations.ts:159` (the stop is a time on the app's own clock);
  `plan_queue_item_events` with `detail_head` beginning `Run cancelled by the end time`, by run and minute (the
  runs of 11 and 12 December at 00:30 to 00:32 UTC; those of 13, 14, 15 and 16 December at 23:30 or 23:31 UTC);
  `plan_queue_runs.config_json` `$.scheduledWindow.endsAt` of the run started at 20:00 UTC on 18 December (23:30
  UTC); `rlm.db` `automations` ("Nightly live checks": `0 21 * * *` in `Europe/Oslo`); this Mac's clock zone was
  last set on 16 December, to Istanbul; `claude_dec-todo.md:396,1100` and
  `docs/plans/2026-12-06-dec-01-queue-keeps-going_plan_livetest.md:78-84` (the seven-run report, an open box);
  `plan_queue_item_events` with `reason` `nightly-file-result` (105 rows in seven runs, for 62 files, 31 of them
  with a pass or a failure in some run); `rlm.db` `automations` (no job made since 4 December reports on the
  nightly run); `src/main/plan-queue/plan-queue-nightly-selection.ts:1-8,78-100`;
  `docs/plans/livetest-remediation-register.md:1152` (LT-1388).

### 21. Worker follow-ups go somewhere (M)
- **Today:** workers wrote about 640 follow-ups in 286 of their 578 reports since 4 December; about 435 came from
  jobs that landed. By keyword, about 115 are addressed to you and about 143 describe a defect. They are shown on
  the job's row and nothing else reads them. A defect that a live-check worker reproduces is another matter: the
  worker files it in the register itself, under a reserved number, in its own copy of the repository, so the row
  reaches the register when the job lands. So a follow-up that describes a defect is either one the worker did not
  reproduce or a pointer to a defect that already has a register number, taken during this job or before it: about
  100 name one (about half of them only numbers taken before their job began), and about 50 begin with one. For 18
  of them the register has no such row: 15 have it on their own job's branch, and none of those 12 jobs has landed
  (on 19 December 11 of them stood set aside and one was queued); the other three belong to jobs that were set
  aside and then discarded. Reviewers leave a second pile of the same kind: a finding below "high" that sits
  beside a serious one, or on a pass, is an optional suggestion the worker is told to skip. There are about 470
  since 4 December, shown only as a folded line on the job's row.
- **Change:** Harness sorts each one, from either pile: something for you goes to the one needs-you list;
  everything else becomes a ticket in your own Linear team, never a client's (for a repository not yet on Linear,
  one list on the Plan Queue page); duplicates merge. A note that only points at a register row is matched to that
  row and makes no ticket; while the register has no such row, as when the job that wrote it has not landed, the
  note stays a ticket. One that also asks for new work is a ticket like the rest, with the row named. Any other
  note that describes a defect is a ticket like the rest until a job reproduces it, and only then goes in the
  register, as the repository's rule asks. None of this starts work by itself. The reviewer also gets a fourth
  kind of finding, "follow-up" (real, but not caused by this change; a critical one still blocks, as in the loop
  engine's rule that item 3 brings across): it never fails the job, it is filed, and the round limit counts only
  what must be fixed now.
- **Learned from:** oh-my-opencode-slim ("Findings that belong to a later pass go to the known-issues list, not
  into a fix loop"). Factory's Missions (April 2026): checkers report and never fix, and findings become new
  work, 21 of 61 features in their published run.
- **Near:** three things you already decided. Step 7.9 of your November Plan Queue plan (approved, not built)
  turns a ticket job's follow-ups into tickets in your private Linear project, never on a client's ticket;
  this item does the same for plan and live-check jobs, where nearly all the follow-ups are. That plan's last
  phase (approved, not started) moves this repository's tracking to Linear, after which the register takes no
  new rows and a defect is a ticket too. And on 5 November you chose to count late minor findings for two
  weeks before deciding whether they go on a follow-up list instead of blocking. The count is on the "Queue
  health" summary and the decision is still owed (December plan 03 brings it to you), so the new "follow-up"
  kind of finding should be decided with it. The loop engine already files a finding that was there before
  the change as a follow-up, for loops only.
- **Adds a step for you?** No new stop. The needs-you list gets about eight more lines a day, which sit unread
  on job rows today; one that a live-check file already asks is merged with it.
- **Evidence:** `plan_queue_items.worker_report_json` (`$.followUps`; 99 name `LT-` and a number, 89 of them from
  live-check jobs, and 49 begin with one; two of the 99 name a live-check file's own labels, `LT-1` to `LT-16`; 49
  of the other 97 name only numbers taken before their job began, by the `reservedAt` time in each number's claim
  file, written at `scripts/lib/lt-id-reservation.mjs:96` and described at `docs/defect-id-reservations.md:9-11`,
  or, below `LT-1130`, by being older than the claim files; 18 name a number with no row in the register or its
  archive on main, in 15 live-check jobs of which none has landed; at 12:30 UTC on 19 December, with no event on
  any of them since 05:21 UTC, 11 were set aside, one was queued and three had been set aside and then discarded,
  on 12 and 17 December (a discarded job stays `parked` but is off the Set aside list,
  `src/shared/utils/plan-queue-discarded.ts:1-4`; a discard deletes the branch and keeps any work for 30 days,
  `src/main/plan-queue/plan-queue-discard.ts:19-21,58`); the 15 notes of the 12 jobs not discarded have the row on
  the job's own branch, as `src/main/plan-queue/plan-queue-prompts.ts:162` tells a worker, and the three discarded
  jobs have no branch; one of their notes names `LT-1138`, taken on 16 November, before its job was created on 11
  December; by 09:30 UTC on 19 December the same jobs had 665 follow-ups in 299 of 596 reports);
  `src/main/mcp/plan-queue-tools.ts:322,326`; `src/main/plan-queue/plan-queue-worker-report.ts:59`;
  `src/renderer/app/features/plan-queue/components/plan-queue-item-list.component.html:55-63,99-102`;
  `src/shared/types/plan-queue-finding-triage.ts:3-16`; `src/main/plan-queue/plan-queue-prompts.ts:307-314`;
  `plan_queue_verdicts.findings_json` (`$.severity` medium or low: 509 since 4 December, 472 of them beside a
  critical or high finding or on a pass); oh-my-opencode-slim `src/skills/deepwork/SKILL.md:85-86`;
  factory.com/news/missions-architecture;
  `docs/plans/2026-11-03-plan-queue-autonomy-and-linear_plan.md:943-946,1670-1679,1711-1757`;
  `docs/plans/2026-11-05-plan-queue-reliability_plan.md:126-132,632-635`;
  `src/main/plan-queue/plan-queue-health.ts:95,163`;
  `docs/plans/2026-12-06-dec-03-close-out-october_plan.md:51,255`;
  `src/main/orchestration/fresh-eyes-blocking.ts:44-48`; `AGENTS.md` (Live-Test Deferral: only a reproduced defect
  is filed in the register); `src/main/plan-queue/plan-queue-prompts.ts:283-286` and
  `src/main/plan-queue/plan-queue-livetest-notes.ts:18-21` (a live-check worker files what it reproduces, under a
  reserved number).

### 22. A free "Replay" provider in the test copy (M)
- **Today:** a live check runs against real Claude, Codex or Copilot sessions, so it needs sign-ins and tokens.
  Test copies already have stand-ins for single cases, each asked for in its own way: a pretend Claude that
  reports a usage limit or gives a timed reply; pretend Antigravity and Cursor tools that report a full context on
  cue (the Cursor one landed on 18 December); a scripted model for OpenCode; a scripted session that raises a real
  question or approval card on request (since 18 November); a pretend Codex backend that drops the connection so
  that Codex retries (since 10 December); a throwaway queue run whose reviewer reports a verdict set beforehand;
  and screens filled with sample data. A copy can also act as if it held a provider's API key (since 16 December)
  and be given pretend Claude usage figures (since 14 December). The live-check runbook lists more: a pretend
  local-model server, a throwaway worker that plays the test Mac, and a scripted `claude` for a worker with no
  sign-ins. Three of these already take a named case, each in its own way: the pretend Claude by a mode in a
  settings file, the question session by a word in the prompt, the throwaway queue run by a named workload. None
  covers more than its own few cases, and Copilot has no stand-in. Outside the test copy, Harness holds six
  recordings of real provider sessions (Claude, Codex, Antigravity and Copilot, made in July), a script that makes
  more from a session's debug record with private text removed, and a function that plays one back. Only tests use
  those, and the step-by-step scripted provider in the code says it is for tests only too. The debug record the
  recordings are made from is switched off.
- **Change:** build on those stand-ins: offer one scripted provider in the test copy of the app, with named
  scenes. The question, the approval, the usage limit and the dropped connection exist already and move under it;
  a long streamed answer and a crash are new there. July's recordings and their recorder are the place to start
  for the long answer: the six are 7 to 22 events long, so it needs a new recording. A live check that only needs
  "a chat that does X" asks for it by name. Checks of what a real provider does keep the real one. The new
  provider gets a row in the runbook's table of test controls, which says of each what it does not prove.
- **Learned from:** t3code's development build registers `Replay (dev)`, a local stand-in agent that "streams
  recorded transcripts without calling a paid model".
- **Near:** the live-check blockers plan made at your request on 14 November (still open) set a rule this keeps. A
  check written for a real provider, a real account or the installed app stays that way until a recorded decision
  rewords it, and stand-in evidence passed off as a real pass is a failure its reviewers look for. So a check
  moves to the stand-in only by being reworded first. May's and July's lists asked for both halves of this, a
  scripted provider and recorded sessions (learned then from opencode and t3code), and both were built for tests:
  the scripted provider in June, the recordings in July. Playing them inside a test copy is the new part.
- **Adds a step for you?** No. It should also leave fewer checks waiting for a sign-in (item 9).
- **Evidence:** `src/main/cli/adapters/scripted-cli-adapter.ts:1-14` (first commit `008c34228`, 3 June);
  `scripts/remote-checks/claude-limit-stand-in.js:4-37,104`;
  `src/main/app/live-test-context.ts:18-21,112-131,138-152`;
  `scripts/remote-checks/antigravity-overflow-stand-in.js:4-7`;
  `scripts/remote-checks/cursor-overflow-stand-in.js:4-7` (commit `028773c95`, after the pin);
  `scripts/remote-checks/opencode-fixture.js:3-12`; `scripts/remote-checks/dev-app-seed.js:2-9`;
  `src/main/cli/adapters/live-test-question-peer.ts:1-19,66-78` (commit `90afd5ff6`, 18 November), used at
  `src/main/cli/adapters/adapter-factory.ts:664`;
  `src/main/ipc/handlers/live-test-question-session-handlers.ts:1-8`;
  `src/main/cli/adapters/live-test-codex-stand-in.ts:1-12` (commit `fa0639d9f`, 10 December);
  `src/main/plan-queue/plan-queue-livetest-fixture.ts:1-21,62`;
  `src/main/plan-queue/plan-queue-livetest-scripted-checker.ts:1-20`;
  `docs/plans/livetest-campaign-runbook.md:128-136,425,538-539` (as at `028773c95`);
  `docs/plans/livetest-capability-repair-runbook.md:13-16` (the table of test controls);
  `src/main/ipc/handlers/live-test-quota-snapshot-handlers.ts:1-10` (commit `616c856f6`, 14 December; the pretend
  keys are commit `7208cff5f`, 16 December); `packages/contracts/src/__fixtures__/provider-events/` (six
  recordings, 7 to 22 events each); `scripts/capture-provider-fixture.ts:30-58,167`;
  `src/main/providers/provider-event-fixture-replay.ts:13-23` (called only by tests and the recorder);
  `docs/plans/2026-07-13-fable-ws1_livetest_completed.md:156-161,200,236-241`;
  `docs/_archive/plans/2026-07-13-fable-implementation-plan_completed.md:95-99,120-121`;
  `docs/_archive/claude_todo_completed.md:71-72` (the list of 18 May, first commit `9e27af754`);
  `src/shared/types/settings-defaults.ts:157` and `settings.json` (`recordProviderEvents` off); t3code
  `docs/operations/00_development.md:60-62`;
  `docs/plans/2026-11-14-livetest-existing-blockers_plan.md:24,27,94,104`.

### 23. Tell the worker the clock (S)
- **Today:** the worker is already told which round it is on ("verification round 2 of 3") and, on nightly live
  checks, the time the queue will end its job. A Codex worker is also told to wrap up when one turn passes 150
  million tokens, and the turn is stopped at 300 million (your Decision 16 of 20 October). No queue worker is told
  tokens used so far or time left. The old loop engine does tell its agent: every round of a staged loop carries
  how many rounds, tokens and how much cost of its limits are left (since June), and since October a Claude loop
  round is told its step limit.
- **Change:** add the two that are missing, in one line each round, and only where the limit is real: how long
  before the run's end time, for a run that has one, and tokens used against a limit, where one exists (Codex's
  150 and 300 million). The line is worded as October's loop note is: "a boundary, not a reason to wrap up early".
  A worker that knows can finish cleanly or split the work, before Harness cuts it off (item 20) or sets it aside.
  Count whether jobs that carry the line end early more often, and drop it if they do.
- **Learned from:** Codex can give each long unattended turn a time budget, or an advisory cost budget in place
  of a deadline.
- **Near:** the register rejects Codex's own goal and token budgets as ways to save tokens. This uses none of them
  and promises no saving; it tells the worker what Harness already knows. Two loop plans you had built,
  September's and October's, carry a warning this keeps to: a model told it is running out wraps up early or gives
  up, so the prompt may say so only when the limit is real. A stronger warning, at 80 to 90 percent of the step
  limit, was parked in October and struck out on 6 December with the other loop follow-ups. Hermes, which both
  plans cite, keeps its own warning off by default and words it "do not stop solely because of this warning".
- **Adds a step for you?** No.
- **Evidence:** `src/main/plan-queue/plan-queue-prompts.ts:256-258,331`; codex
  `codex-rs/protocol/src/openai_models.rs:642-647,691,711`;
  `docs/decisions/rejected/context-and-loop-strategies.md:41-45`; `src/shared/types/settings-defaults.ts:410-413`;
  `src/main/cli/adapters/codex/codex-turn-ceiling-controller.ts:22-27`;
  `docs/plans/2026-10-20-oct2-decisions-for-james_completed.md:125-131`;
  `src/main/orchestration/loop-stage-prompt-helpers.ts:22-33,48` (first commit `76ba63c46`, 30 June), used at
  `src/main/orchestration/loop-continuation-prompt.ts:78`;
  `docs/_archive/plans/2026-06-26-loop-engine-overhaul-spec_completed.md:590-597`;
  `src/main/orchestration/loop-step-limit.ts:2-6` (commit `06201b4b0`, 15 October), used at
  `src/main/orchestration/loop-iteration-prompt.ts:30`;
  `docs/plans/2026-09-03-enhancements-backlog_plan_completed.md:7,293-295,321-323,986`; `claude_oct-todo.md:593`;
  `docs/plans/2026-10-10-oct-phase2-loops-converge_plan_completed.md:1802-1804`;
  `docs/plans/2026-11-03-oct-parked-followups_plan.md:187`; hermes-agent `agent/turn_iteration_prep.py:41-45` and
  `hermes_cli/config_defaults.py:63-65`.

### 24. The reviewer is told when a job changes its own checks (S)
- **Today:** the reviewer is already told to fail work where a test was weakened to pass. Two guards stand in
  front of it. Harness runs a folder's check commands itself, for the job's exact commit, before any reviewer
  starts, and a failure, or a run that found no tests, goes straight back to the worker. And a reviewer's pass is
  refused when a check is missing, was run for another commit, or the plan's text changed during the review. Since
  November the reviewer is also shown what the job changed in its own plan since it started: the open items
  recorded at the start, and any that were removed or reworded. The commands themselves are a Harness setting,
  outside the job's folder (a session with the privileged settings command has been able to change that setting
  since 4 December, and each change is logged). None of this sees a change to the files those commands read: the
  tests, the scripts, the test settings. The reviewer is given the list of files the job changed (since November),
  but nothing marks which of them the check commands read.
- **Change:** when a job's changes touch its own check command's files, or the tests its plan names as the finish
  test, the reviewer is told and must rule on it: a mark on the list of changed files it already gets, beside the
  note it already gets about the plan's own text. No block and no question to you.
- **Learned from:** Hermes fingerprints the check's files when a goal's check is set and refuses the result if
  they changed: "gate not run: frozen path(s) changed".
- **Adds a step for you?** No.
- **Evidence:** `src/main/plan-queue/plan-queue-prompts.ts:531`;
  `src/main/plan-queue/plan-queue-ticket-prompts.ts:142`; hermes-agent
  `hermes_cli/goals/manager.py:337,358,1453-1467`;
  `src/main/plan-queue/plan-queue-verification.ts:143-157,164-176`;
  `src/main/plan-queue/plan-queue-verification.ts:216-217` and
  `src/main/plan-queue/plan-queue-prompts.ts:462-463,550` (the reviewer's "Change summary", the job's
  `git diff --stat`; first commit `93f0c9298`, 9 November);
  `src/main/plan-queue/plan-queue-gate-receipts.ts:84-88,337-340`;
  `src/main/core/config/settings-plan-queue-policy.ts:23`; `src/main/core/config/settings-privileged-keys.ts:4-9`;
  `src/main/plan-queue/plan-queue-plan-pins.ts:1-7` (first commit `08f011789`, 4 November), recorded when the job
  starts at `src/main/plan-queue/plan-queue-item-flow.ts:228` and put in the reviewer's instructions at
  `src/main/plan-queue/plan-queue-prompts.ts:561`; `claude_oct-2-todo.md:418`.

### 25. Pull requests and outside checks, for repositories that are pushed (M)
- **Today:** the queue lands on the local branch. Since November a queue session is blocked from pushing,
  whichever AI tool runs it, and a Claude one is also refused the commands that open or merge a pull request.
  Harness itself can already push a branch and open a pull request: a part built in July, with a switch for each
  repository ("Allow PR creation", off by default, on the Source Control panel) and a question to you every time.
  Nothing on any screen starts it yet, and the Plan Queue does not use it. Harness also has a built engine that
  watches a pull request's checks and review and sends failures back to the agent, and can merge one for a session
  you have switched that on for. The Plan Queue does not use that either; the repository-jobs feature does.
- **Change:** for a repository where you have switched "Allow PR creation" on, the queue prepares the branch and
  the pull-request text and hands them to that built part, which asks you once for each pull request, as it does
  today, and then pushes and opens it. Harness watches the outside checks and review and fixes what fails. Workers
  stay blocked from pushing, and merging stays yours.
- **Learned from:** Amp (the agent subscribes to its pull request's comments, reviews and checks, and a failing
  check arrives in the same thread).
- **Near:** step 1.9 of your November Plan Queue plan (built) put that block on every queue session, and the plan
  lists pushing and pull requests under "Not in this plan". Its rule that a ticket can never authorise a push
  stays. The switch is yours to set: Harness's ordinary settings tool refuses it, though since 4 December a
  session with the privileged settings command can change it, and each change is logged (as with item 24's check
  commands). The question each time is a built rule, that publishing outside Harness always asks, and it stays; a
  standing yes that pushed without asking would change that rule and is not proposed. Harness asks it in a window
  of its own, which Computer Use (agents driving apps on this Mac) is refused at the Trusted level, the default
  and this Mac's setting; the level above it, Unrestricted, lifts that refusal. The level is a Mac-wide setting:
  like the switch, it is closed to the ordinary settings tool and open to the privileged command, and a queue run
  started with the option that loosens settings raises it to Unrestricted until the run ends (no run on record has
  been started that way). The July plan that built the pull-request part left the rest as backlog (pull-request
  states on the Work board, closing down after a merge, taking in issues), and this is the first of those, for
  queue jobs.
- **Adds a step for you?** One switch per repository, which exists, and the one question per pull request that
  Harness already asks. Today each one is pushed and opened outside the queue.
- **Evidence:** `src/main/reactions/reaction-engine.ts:411-413`, `reaction.types.ts:125-126`;
  `getReactionEngine()` is called from `src/main/repo-jobs/repo-job-service.ts:440,515` and nowhere under
  `src/main/plan-queue`; ampcode.com/news/github-listeners;
  `src/main/plan-queue/plan-queue-push-guard.ts:1-16,57-59`; `src/main/instance/instance-lifecycle.ts:859-871`;
  `docs/plans/2026-11-03-plan-queue-autonomy-and-linear_plan.md:302-304,1324,1807`;
  `src/main/vcs/pr-creation-service.ts:1-30,281-300,335-345` and `src/shared/types/settings-defaults.ts:450` (the
  two gates; the switch is off by default);
  `src/renderer/app/features/source-control/source-control-repo-actions.component.ts:150-171` (the switch on
  screen); `src/main/ipc/handlers/vcs-handlers.ts:905-916`, whose only caller under `src/renderer` is its own
  service method (`src/renderer/app/core/services/ipc/vcs-ipc.service.ts:259-270`);
  `src/main/core/config/settings-control-policy.ts:482-485` and
  `src/main/core/config/settings-privileged-keys.ts:4-9` (since 4 December the privileged command writes every
  setting and logs each write: `src/main/mcp/orchestrator-settings-tools.ts:378-394`);
  `src/main/desktop-gateway/desktop-app-policy.ts:11-21,145-151`,
  `src/shared/types/desktop-gateway-settings.types.ts:1-18,36-43` and
  `src/main/core/config/settings-control-policy.ts:455-457` (the built-in refusal of Harness's own window applies
  at Guarded and Trusted and not at Unrestricted; Trusted is the default and what `settings.json` held at 12:08
  UTC on 19 December; a session that carries a level of its own uses that one,
  `src/main/desktop-gateway/desktop-computer-use-policy.ts:41-51`);
  `src/main/plan-queue/plan-queue-relaxation.ts:22-28,76-84`,
  `src/main/plan-queue/plan-queue-bootstrap.ts:111-114`, `src/main/plan-queue/plan-queue-run-create.ts:183` and
  `src/main/mcp/plan-queue-tools.ts:153,166` (the option, an argument of the tool that starts a run, writes the
  app's own setting; all 741 runs on record have it off, read at 12:08 UTC on 19 December);
  `docs/plans/2026-07-30-sibling-audit-round2_plan_completed.md:290-305`;
  `docs/plans/2026-08-19-open-decisions-resolved.md:84-92`; `src/main/reactions/reaction-auto-merge.ts:1-11`.

## D. Loops, rebuilt as goals (Decision 1)

### 26. Goals run through the Plan Queue: one engine (L)
- **Today:** the loop engine is 182 files and about 35,000 lines. Of 141 runs, 22 completed and 32 ended waiting
  for your review; the last started on 23 September. Its finish check ran in 32 of 2,874 rounds. It has its own
  reviewer from another provider (switched on in 107 of the 141 runs), its own landing and its own usage waits, so
  Harness has two engines doing the same jobs. The Plan Queue is the one in daily use, and only it has the Set
  aside agent. Since 9 December a plan file dropped on a chat with "keep going" already becomes a Plan Queue job.
  The queue also takes work that is not a plan file: seven jobs between 7 and 12 December came from two Linear
  tickets, each with a brief Harness wrote from the ticket; none has landed.
- **Change:** extend that from a plan file to any goal: a goal becomes a third kind of work the queue takes,
  beside plan files and Linear tickets. "Keep going until done", or `/goal` typed in a chat, creates a goal that
  the queue owns. Each round is reviewed and landed by the queue like any job, then the finish test is run, then
  the next round starts. In a folder the queue cannot take (one that is not a git repository, or not one of the
  folders saved for the queue), `/goal` keeps starting the old loop, as the keep-going route already does there.
  The old loop screens stay frozen.
- **Learned from:** oh-my-codex 0.21 removed 25 skills, most of them folded into others. Its loop-until-done skill
  is now a stub that sends you to its main goal skill and calls what it used to do a goal run with a single goal;
  the separate `omx ralph` command and its runtime were kept.
- **Near:** two rejected ideas. "Fresh session every loop round" was rejected as the default because cold starts
  re-read everything, so a goal keeps one worker session across its rounds, as the queue already does across a
  job's fix rounds. "openclaw goals engine" was rejected because Harness's loop engine was richer; this adds no
  engine, and runs goals on the one in daily use. October also parked one alternative until loops came back:
  handing a goal to Codex's own goal feature. This is the other answer: Harness owns the goal, so it works with
  every provider. June's decision record for `/goal`, which lists you as decider, chose the same way: `/goal`
  starts Harness's own loop and is not handed to an AI tool's own goal feature. Harness already reads a Codex
  thread's own goal and pauses it when you stop a turn; showing it on screen is the parked part. Five runs of the
  old engine are still paused, from May to July. On 18 December you approved closing them for good; the command
  for that landed the same day, and the five closes wait for a restarted Harness. December plan 08 struck 19
  parked loop follow-ups on 6 December as "loops get no more features". They are additions to the old engine,
  which stays frozen, so they stay struck under Decision 1 (a). One repair to the old engine is open: a plan of 16
  December fixes two faults in paused loops (one woken too early, one written to when its chat is opened). The job
  that built it failed six reviews and was set aside at its round limit on 18 December, so nothing of it is on
  main.
- **Adds a step for you?** No.
- **Evidence:** `loop-mode.db` `loop_runs` (`status`, `started_at`, and `config_json`
  `$.completion.crossModelReview.enabled`: 107 of 141), `loop_iterations` (`verify_status`: not-run 2,842, failed
  17, passed 15); `src/shared/types/loop.types.ts:306-342`;
  `src/main/orchestration/loop-provider-limit-handler.ts:36`;
  `src/main/orchestration/loop-worktree-lifecycle.ts:10-30`;
  `src/renderer/app/features/instance-detail/keep-going-plan.ts:5-8,21,63,83-102` (the fallback to a `/goal` loop
  in a folder that is not a git repository or not saved for the queue; the saved folders are read at
  `src/renderer/app/features/instance-detail/input-panel.component.ts:1579-1580`);
  `src/main/commands/goal-loop-command.ts:74-76` (the `/goal` command); `claude_dec-todo.md:464,1033` and
  `docs/plans/2026-12-06-dec-08-one-name-less-on-screen_plan.md:7,54,57,99` (the four parts of the 6 December
  answer, `/goal` among them); `src/main/plan-queue/plan-queue-item-flow.ts:759-762`; oh-my-codex
  `docs/release-notes-0.21.0.md:9`, `skills/ralph/SKILL.md:1-12`;
  `docs/decisions/rejected/context-and-loop-strategies.md:5-9`;
  `docs/plans/2026-11-03-oct-parked-followups_plan.md:108-238` (19 rows struck on 6 December; the Codex goal row
  at `:238` is not); `src/main/cli/adapters/codex-app-server-turn-adapter.ts:112-141`, called on an interrupt at
  `src/main/instance/instance-manager.ts:1386`; `src/main/plan-queue/plan-queue-work-sources.ts:11-27` and
  `packages/contracts/src/schemas/plan-queue.schemas.ts:29-31` (two kinds of work source); `plan_queue_runs` (7
  runs of kind `tickets`, 7 to 12 December) and `plan_queue_items.source_kind` (`linear` 7, for two tickets; all
  seven discarded, none landed); `src/main/plan-queue/plan-queue-linear-source.ts:31,137`; `loop_runs` (5
  `paused`, the only runs with no end time);
  `docs/plans/2026-12-18-close-stored-loop-command_plan_livetest.md:10,13-27`;
  `docs/plans/2026-10-20-oct2-later_livetest.md:27`; commit `02cb69725` (18 December);
  `docs/_archive/plans/2026-06-27-goal-command-loop-integration-adr_completed.md:3-5,93-96`;
  `docs/plans/2026-12-16-loop-early-wake-on-sonnet-move_plan.md:1-8,48`; `plan_queue_items` and
  `plan_queue_verdicts` (that plan's job is `parked` at `round-limit` since 12:04 UTC on 18 December, after six
  FAIL verdicts that day; the plan's Status still reads "independent verification pending").

### 27. Every goal has a finish test that Harness runs (M)
- **Today:** a goal started in a folder where Harness finds a check command already finishes by itself when that
  command passes. A goal with no check command, an investigation, or a goal in a folder another session is editing
  falls back to your sign-off and stops at the agent's first claim that it is done. The Plan Queue, for its part,
  already settles one kind of question by itself: a start-of-job question marked as a technical choice, with a
  recommended option and nothing risky about it. It notes the choice on the job as an "Automatic technical
  decision" (five jobs since 4 December). The note sits behind "Details" on the job's row on the Plan Queue page,
  and on the phone's job screen, until the job's first round of work is saved; after that no screen shows it. It
  never reaches the Needs you list and has no Undo.
- **Change:** the finish test is written down before work starts and Harness runs it; if the worker changes the
  test's own files, the reviewer is told and rules on it (item 24). Where no command is possible, as in an
  investigation, a reviewer from the other provider decides from evidence only. Only "blocked on something only
  you can give" pauses for you. What a goal decides for itself on the way is listed under Needs you as "Decision
  applied, tell me if wrong", with Undo, and so is each "Automatic technical decision" the queue makes. That last
  part needs no goals, so it stands whatever you answer to Decision 1.
- **Learned from:** Hermes (a check command that must pass before any model judge is asked). opencode's goal
  reviewer: "The assistant claiming the goal is met is not evidence" and "When in doubt, answer continue".
  oh-my-codex: "No optimization work may start until an evaluator command and pass/fail contract exist".
- **Near:** the rejected "loop definition-of-done card", turned down because the leak was the stop rule and not a
  missing card. This item is the stop rule: a test Harness runs, where the loop engine's own check ran in only 32
  of 2,874 rounds. There is no card for you to fill in: Harness drafts the test. On 10 October you chose that a
  loop you start yourself may end "with notes", listing the checks it skipped, while the Plan Queue stays strict.
  A goal keeps both: a round lands only when it passes review, and the goal itself may end "partly done" with a
  written account (item 29). The "Decision applied" list is also your choice of 10 October, built for a loop's own
  questions. The Plan Queue sends that list only its questions, so a goal on the queue has to bring the list
  along. The old engine had a form of this finish test from July to early September: the agent wrote each phase's
  acceptance criteria and commands before it started, Harness ran the check before round one, and a final audit
  could refuse the finish. On 4 September, for loops you start, the first two were switched off and the audit was
  set to report without refusing: a choice the implementer made under your "fully implement" request, because the
  instruction was repeated every round and the refusing audit sent finished loops round again. 35 runs had all
  three on. October rebuilt the start check to run in the background for a goal that builds something; no loop has
  run since. June's decision record for `/goal`, which lists you as decider, chose your sign-off over a model's
  own say-so where there is no check command, and left a no-check mode "to revisit". This item is that revisit,
  with three differences: Harness drafts the test once, nothing is repeated each round, and the ruling is the
  queue reviewer's verdict, given through a tool and not read out of free text.
- **Adds a step for you?** No; it removes the sign-off.
- **Evidence:** `src/main/orchestration/goal-command-loop.ts:9-23`;
  `src/main/orchestration/loop-start-config.ts:40`; opencode `packages/core/src/plugin/goal/judge.txt`;
  hermes-agent `hermes_cli/goals/manager.py:1453-1476`; oh-my-codex `skills/performance-goal/SKILL.md:15`;
  `docs/decisions/rejected/context-and-loop-strategies.md:35-39`; `claude_oct-todo.md:935,945-946`;
  `src/main/orchestration/loop-finish-phase.ts:9,80-95`; `src/shared/attention/question-need.ts:60-70`;
  `src/shared/types/loop-outstanding.types.ts:47-48`;
  `src/renderer/app/features/workboard/needs-you-sources.ts:102-105,117-122`;
  `packages/contracts/src/schemas/plan-queue.schemas.ts:168-188` (a worker's report has no list of its choices);
  `src/main/plan-queue/plan-queue-readiness.ts:32-44`, used at `:93,190` and at
  `src/main/plan-queue/plan-queue-run-start.ts:109-110`; `plan_queue_items.answer` beginning
  `Automatic technical decision` (5 rows since 4 December, 77 ever); the same note is put in the job's `detail`
  (`src/main/plan-queue/plan-queue-readiness.ts:42`), which is shown at
  `src/renderer/app/features/plan-queue/components/plan-queue-item-list.component.html:118-120` and
  `apps/mobile/src/app/features/plan-queue/plan-queue-detail.component.ts:28`, kept when the worker starts
  (`src/main/plan-queue/plan-queue-item-flow.ts:349-351`) and cleared when its round is saved (`:521-522`); the
  old engine's form of the finish test: `src/main/orchestration/loop-plan-packet.ts:21-31`,
  `src/main/orchestration/loop-final-audit.ts:74-90`, `src/main/orchestration/loop-start-config.ts:165,275-282`,
  `src/main/orchestration/loop-coordinator.ts:1892-1897`,
  `docs/_archive/plans/2026-06-27-supergoal-inspired-loop-planning-audit_completed.md:5,16,26-31`,
  `docs/plans/2026-09-03-enhancements-backlog_plan_completed.md:7,11,435-441`, commits `76ba63c46` (30 June) and
  `bff2dad98` (4 September), `loop_runs.config_json` `$.audit` (gate, record and prompted in 35 runs from 1 July
  to 3 September; observe, off and off in 9 from 5 to 23 September; absent from the 97 before),
  `docs/plans/2026-10-10-oct-phase2-loops-converge_plan_completed.md:2194-2199,2292-2294`;
  `docs/_archive/plans/2026-06-27-goal-command-loop-integration-adr_completed.md:3-5,93-103,142-155` (and
  `:160-166,174-179`); `src/main/mcp/plan-queue-tools.ts:330-331`.

### 28. "Improve a number" goals (M)
- **Today:** the old loop engine has had a keep-or-put-back step since July. After each round it commits the work
  and keeps that commit only if Harness's own score for the round went up; otherwise it puts the folder back to
  the last kept commit. The score is Harness's own sum (the round's progress verdict, whether the check passed,
  counts of passing and failing tests, errors), not a number the goal's test prints. The step is off unless a run
  asks for it, no screen has a switch for it, and none of the 141 runs had it on. The June loop spec records your
  approval of 2 July for the cautious form: a separate working copy only, never the main checkout.
- **Change:** a goal whose finish test prints a number: lint warnings, failing tests, hard-coded colours (item
  37), replay cases passed (item 4). It is that keep-or-put-back step, moved to goals on the queue and scored by
  the printed number. A round is kept, and lands, only if the number improves and the checks pass; otherwise
  nothing lands and the job's own folder goes back to the best state so far. As you approved in July, nothing is
  ever put back in the main checkout. The goal ends when the number has not improved for two rounds, or at a fixed
  count of rounds.
- **Learned from:** Andrej Karpathy's "autoresearch" (March 2026): "It modifies the code, trains for 5 minutes,
  checks if the result improved, keeps or discards, and repeats." jean snapshots a folder's tracked and untracked
  files before and after every turn, so any round can be undone exactly. July's step in the old engine was taken
  from oh-my-codex's autoresearch runtime, which keeps a candidate commit only on a better score and otherwise
  resets to the last kept one.
- **Near:** the rejected "default $30 loop cap", which you removed on 2 September. This sets no money ceiling;
  its bound is a count of rounds, as December's rule that every automatic retry is bounded asks.
- **Adds a step for you?** No.
- **Evidence:** github.com/karpathy/autoresearch (README); jean `internal/projects/checkpoints.go:27,284`;
  `docs/decisions/rejected/context-and-loop-strategies.md:17-21`; `claude_dec-todo.md:63`;
  `src/main/orchestration/loop-commit-ratchet.ts:100-150,153-169` (first commit `fb42ca63f`, 2 July), run after
  every round at `src/main/ipc/handlers/loop-handlers.ts:50,120-132`;
  `packages/contracts/src/schemas/loop-phase4.schemas.ts:3-8` (off by default, a separate working copy only);
  `loop_runs.config_json` `$.phase4.commitRatchet.enabled` (false in the 40 runs that carry the setting, absent
  from the other 101); no file under `src/renderer` or `apps/mobile/src` names it;
  `docs/_archive/plans/2026-06-26-loop-engine-overhaul-spec_completed.md:629-638,677-682`; oh-my-codex
  `src/autoresearch/runtime.ts:513,1063-1065`.

### 29. Goals that end by themselves (S)
- **Today:** a loop you start yourself already ends by itself when it stalls: after three rounds running with no
  progress and no file changes, or after eight rounds that close no task on its list. A third way needs the final
  audit set to refuse a finish, which since 4 September a loop has only when it is set by hand (item 27's "Near"):
  the audit failing the same way three times, with a short fix note from Harness after the second. It ends "for
  review" with the reason written out, and since November it merges nothing: its work stays on its own branch for
  you to look at. Nine of the 141 recorded runs ended that way: eight by the first two, and one, on 14 July, by
  the third. A loop pauses for you only after two automatic nudges to change approach have not helped, or in the
  older strict mode, which a `/goal` with no check command uses. A loop whose task list is closed gets up to three
  finish rounds and may then end "with notes". On 16 December you chose that a loop you started yourself pauses
  and tells you when a step keeps timing out, instead of ending with an error (built on 17 December); a loop
  nobody is watching still ends. Some waiting is built too. A loop's agent can ask to be woken after one minute to
  an hour instead of stopping, and a loop that says a tool is broken is tested once before it pauses. On the Plan
  Queue a job with no usage left waits and is tried again for up to a day, and since 17 December a job that lost
  its connection waits for the internet and is sent its prompt again.
- **Change:** a goal ends the same way, sooner: two landed rounds that do not move the finish test end it as
  "partly done", with a written account of where it got to and a follow-up job. A goal also ends when its last few
  rounds keep touching the same problem with ever smaller changes. For a block a worker reports that is neither of
  the two the queue already waits out (no usage, no connection), Harness looks again after 2, 5 and 10 minutes
  before it holds.
- **Learned from:** Claude Code's workflow guide uses the same stop in its own example: "until the type check
  passes or two rounds in a row make no progress". Hermes re-checks a "waiting on you" block after 120, 300 and
  600 seconds. Codex marks a goal blocked only after the same block repeats for three turns. The warning is
  claw-code: 113 of its 324 commits since 4 December cite one issue, with 97 release commits alongside.
- **Near:** inside a round the queue's own rules apply unchanged: a job that changed nothing since its last failed
  check is set aside, and a job will pause after the same finding three times once your 18 December choice is on
  main (today such a job is set aside at its round limit). This item is one level up, about the rounds of a goal:
  two landed rounds that do not move the finish test. On 8 November you chose that a stalled loop merges nothing.
  A goal differs, and Decision 1 (a) says so: each round lands once it passes review, so a goal that ends "partly
  done" has already landed its finished rounds. Your 16 December choice was for pause, and a goal keeps it: a step
  that keeps timing out holds and tells you. That choice left loops nobody is watching to end as before, so a goal
  started by an agent or an event (item 30) ends there, with its account. What ends by itself here is a different
  case, rounds that land and do not move the finish test.
- **Adds a step for you?** No; it removes the pause that the strict mode and the two-nudge case still have, and
  keeps the one for a step that times out.
- **Evidence:** `src/main/orchestration/loop-nonconvergence.ts:225-262,414` and
  `src/main/orchestration/loop-auto-unstick.ts:1-15` (the pause after two nudges);
  `src/main/orchestration/loop-start-config.ts:184-192` (the default mode; `loop_runs.config_json`
  `$.completion.mode` is `review-driven` in 105 of 141 runs);
  `src/main/orchestration/loop-coordinator.ts:3223-3258,3284-3327,3430-3438`;
  `src/main/orchestration/loop-review-stall-policy.ts:24-46`; `src/shared/types/loop-config-defaults.ts:84,93-94`;
  `src/main/orchestration/loop-phase-recovery.ts:58-80`, reached only from
  `src/main/orchestration/loop-final-audit-blocked-completion.ts:52`, whose callers each need the audit on `gate`
  and failed (`src/main/orchestration/loop-coordinator.ts:1658,2819,3130`,
  `src/main/orchestration/loop-review-driven-terminal.ts:42` and
  `src/main/orchestration/loop-final-audit-blocked-completion.ts:119`); `loop_runs.end_reason` (8 beginning
  `Review-driven loop stalled`, 1 July to 3 September, and 1 beginning `Phase recovery handoff`, 14 July);
  `src/main/orchestration/goal-command-loop.ts:90-94`; `src/main/orchestration/loop-control.ts:21-22,475` (first
  commit `4a20584a4`, 1 July) and `src/main/orchestration/loop-terminal-intent-actions.ts:29-44`;
  `src/main/orchestration/loop-blocked-file-handler.ts:34-73`;
  `src/main/plan-queue/plan-queue-usage-wait.ts:1-3,29-30,134-135`;
  `src/main/plan-queue/plan-queue-connection-wait.ts:1-22` (first commit `9c4d6df4a`, 17 December);
  code.claude.com/docs/en/workflows; hermes-agent `hermes_cli/goals/manager.py:1133`; codex
  `codex-rs/ext/goal/templates/goals/continuation.md:18-21,44-47`;
  `git -C claw-code log --since=2026-12-04 --oneline`; `src/main/plan-queue/plan-queue-progress.ts:82,103-124`
  (the switch for the pause is still off at the pin and at `028773c95`);
  `docs/plans/2026-10-20-oct2-phaseC-queue-that-finishes_livetest.md:241-242`;
  `src/main/orchestration/loop-merge-hold.ts:1-15`; `src/main/orchestration/loop-finish-phase.ts:9,80-95`;
  `docs/plans/2026-10-11-oct-followups_plan_completed.md:25,1169-1174`;
  `docs/plans/2026-10-10-oct-phase2-loops-converge_livetest.md:3-7,16`;
  `src/main/orchestration/loop-attempt-review-pause.ts:107-120` (commit `474e74839`, 17 December).

### 30. Agents and events can start a goal; goals that stand (M)
- **Today:** an agent can list and resume a loop and, in the code since 18 December, close one. It cannot start
  one. A scheduled job can already be set to run as an old-style loop, and none is. Harness already starts a queue
  run by itself for a ready Linear ticket when an account's weekly allowance is about to reset (item 11).
- **Change:** a chat or a scheduled job can start a goal. A standing goal ("keep this repository's nightly checks
  passing") wakes on a failed check or a ticket you have approved, makes queue jobs, keeps its own notes file
  and sleeps when all is well.
- **Learned from:** Factory's Workstreams (December 2026) are agents that "run continuously towards an outcome
  for days, weeks, and even months".
- **Near:** not the rejected "manager agent": a schedule, queue jobs and a notes file. A scheduled run already
  stops after 90 minutes unless the job sets its own limit (October's Decision 17), so a standing goal does
  its work as queue jobs. Since November only you hand work to Harness: a ticket is never taken up until you
  approve it, and a standing goal keeps to that.
- **Adds a step for you?** No.
- **Evidence:** `src/main/mcp/loop-cli-contracts.ts:4-8`; `src/shared/types/automation.types.ts:87-92,165`;
  `src/main/automations/automation-runner.ts:448`; `src/main/automations/automation-run-policy.ts:11`;
  factory.com/news/autoresearch (17 December 2026);
  `docs/plans/2026-11-03-plan-queue-autonomy-and-linear_plan.md:140-141,300-301`.

## E. The screen

### 31. "Since you last looked": one morning view of everything (M)
- **Today:** the only "while you were away" summary is built from loops and nothing else, so it has had nothing to
  show since September. Of 510 landings since 4 December, 215 happened between 23:00 and 08:00 Istanbul time. Each
  queue run does end with a note to its own chat (what landed, what was set aside and why, and for live checks
  what needs you). The Plan Queue page has a 14-day "Queue health" summary, a "History" list of finished runs that
  each open to their jobs, and a "Set aside" tab that groups set-aside jobs from every run by why they stopped.
  Nothing gathers these into one view of what happened since you last looked.
- **Change:** when you come back, three short groups from records Harness already keeps, with no model: Finished
  (what landed since you last looked, from every run), Set aside, and Needs you, which is the one list Harness
  already has. Set aside is grouped the way the Plan Queue page will group it (see Near), not a second way. The
  same on the phone.
- **Learned from:** agent-orchestrator ends every unattended wake as one of silent, digest, tell or act ("When
  unsure, choose digest over tell") and sends digests together as one "While you were away" message.
- **Near:** not the rejected "idle nudges": it interrupts nothing and appears only when you open Harness.
  October's Phase 3 made "Needs you" one list with one number everywhere and turned down a separate panel, so the
  third group shows that list and builds no second one. The phone has its own "Needs you" list, of prompts and
  finished sessions; making it match the desktop's is an October follow-up parked for your say, and "the same on
  the phone" is that yes. The view reads this Mac's records, so it will not show what the home base finished.
  Seeing the home base from this Mac is "stage 3" of that plan, which you chose on 14 November to leave until the
  move has run for two weeks. October's Phase 3 also allows one notice row at a time, in a fixed order, and
  today's "While you were away" notice is second from last in it, so it is folded away whenever a question waits.
  The morning view is a page that row can open, not a longer banner. Step 6.3 of your November reliability plan,
  carried into December's V3 (plan 09 Steps 2 and 4, not started), regroups the Set aside tab by what you do next
  and the Now tab by whose turn it is. The morning view takes its Set aside group from that, so it comes after
  plan 09.
- **Adds a step for you?** No.
- **Evidence:** `src/main/orchestration/away-recap.ts:2`; `src/main/ipc/handlers/loop-handlers.ts:512`;
  `plan_queue_item_events` (`to_state='landed'`, `at`); `src/main/plan-queue/plan-queue-messages.ts:156-170`, sent
  at `src/main/plan-queue/plan-queue-coordinator.ts:774`; `src/main/plan-queue/plan-queue-health.ts:1-17`;
  `src/renderer/app/features/plan-queue/plan-queue-page.component.html:108-120,123-130` and
  `src/renderer/app/features/plan-queue/plan-queue-page.component.ts:96` (History and the Set aside tab);
  `src/renderer/app/features/plan-queue/components/plan-queue-parked-list.component.ts:53-57`;
  `docs/plans/2026-11-05-plan-queue-reliability_plan.md:683-688`; `claude_dec-todo.md:704-712,890`;
  `docs/plans/2026-12-06-dec-09-queue-page-settings-frame_plan.md:5,117-119,192-194`; agent-orchestrator
  `backend/internal/session_manager/prompt_v2.go:91-98`, `backend/internal/domain/orchestrator_wake.go:33`;
  `src/renderer/app/features/workboard/needs-you.store.ts:36`;
  `docs/plans/2026-10-10-oct-phase3-calm-screen_plan.md:170-198`;
  `src/renderer/app/core/notices/notice-slot.service.ts:3-19,28-34`;
  `src/renderer/app/shared/away-recap/away-recap-banner.component.ts:86`;
  `apps/mobile/src/app/features/inbox/needs-you.store.ts:16-26`;
  `docs/plans/2026-11-03-oct-parked-followups_plan.md:21-26`;
  `docs/specs/2026-11-13-keep-working-while-mac-away_spec_planned.md:147-154,255-257`;
  `docs/plans/2026-11-14-keep-working-while-mac-away_plan.md:479-482`.

### 32. A "Finished" review: what each landed job changed (M)
- **Today:** the commit each job landed is recorded, and no job shows it, on the desktop or the phone. Harness's
  own version-control page lists recent commits, and choosing one shows its name, message and author but not what
  it changed: the diff is fetched and never drawn, because the diff panel shows only for a changed file in the
  working folder. A landed commit's message does name its plan and its job, so you can pick a job's commit out of
  that list by name; on screen, that is as far as the link goes. (A set-aside job's row does show how many files
  and lines the job changed.) So to see what a job changed you leave Harness for git. A chat already has this in
  small: under each finished reply, a line saying what the turn changed and a button that opens a review of those
  files (since November), and in its Source Control panel a diff view where you mark lines, comment on them and
  send the comments back to the session (since 1 August). None of it reaches a queue job.
- **Change:** each finished job opens to a plain summary, the reviewer's line, the files changed and the diff.
  Harness has two diff viewers; the one in a chat's Source Control panel also takes comments on marked lines, so
  it is the better fit. A short guided tour comes first: the two or three judgement calls worth a look, with
  routine changes grouped at the end. Three buttons: Looks good, Undo this (a revert job through the queue), and
  Follow up, which takes a note on the lines you mark and files it where item 21 sends follow-ups.
- **Learned from:** t3code's review guide (ordered stops, each marked as a trade-off, contract, product, risk or
  accessibility point). The comment view came from the same project.
- **Adds a step for you?** No. Nothing waits on it.
- **Evidence:** `plan_queue_items.landed_commit` is set on every landed job; the search
  `rg -i "landedCommit|landed_commit" src/renderer apps/mobile/src --glob '!*.spec.ts'` returns nothing;
  `src/renderer/app/features/vcs/vcs-page.component.html:216-238,240-275` (the diff viewer sits inside
  `@if (selectedFile())`) and `src/renderer/app/features/vcs/vcs-page.component.ts:258-292` (choosing a commit
  clears the chosen file at `:260`, then loads a diff that nothing draws);
  `src/main/plan-queue/plan-queue-item-landing.ts:361-362` (a landed commit's message: the plan's name, then
  "Landed by Plan Queue" and the job's id); `src/main/workspace/git/vcs-manager.ts:639` (the commit list shows
  each message's first line); `src/renderer/app/shared/components/diff-viewer/diff-viewer.component.ts`;
  `src/renderer/app/features/plan-queue/components/plan-queue-parked-list.component.ts:53-56` and
  `src/renderer/app/features/plan-queue/components/plan-queue-parked-list.component.html:122` (a set-aside row's
  count of changes); t3code `packages/contracts/src/pullRequestReviewGuide.ts:8-41`;
  `src/renderer/app/features/instance-detail/turn-summary-row.component.ts:1-13,34-40` (first commit `9f7be3041`,
  7 November), used at `src/renderer/app/features/instance-detail/output-stream.component.html:399`;
  `src/renderer/app/features/instance-detail/instance-review-panel.component.ts:1-6`;
  `src/main/vcs/turn-file-baseline.ts:1-7`; `claude_oct-2-todo.md:776-783`;
  `src/renderer/app/features/source-control/source-control-diff-view.component.ts:18-28`;
  `src/renderer/app/features/source-control/diff-review-draft.store.ts:1-7` (commit `95590c272`, 1 August; its
  plan records it built on 31 July); `docs/plans/2026-07-30-sibling-audit-round2_plan_completed.md:613-620`.

### 33. Plan Queue jobs on the Work board, with progress (M)
- **Today:** the Work board shows sessions, loop runs, scheduled runs, repository jobs and memory reviews. Of the
  Plan Queue, the busiest engine, only its open questions reach the board ("Plan Queue has 2 questions for
  you"); its jobs do not. The Plan Queue page labels each step job "Step 2 of 5", and nothing shows how many of
  a plan's steps have landed.
- **Change:** queue jobs become cards on the board: Waiting, Working, Needs you, Done. Each plan gets a bar
  ("step 3 of 10 landed") and each goal shows its finish test ("2 of 5 passing").
- **Near:** December plan 09 reshapes the Plan Queue page itself. This is the board across all engines.
- **Adds a step for you?** No.
- **Evidence:** `src/renderer/app/features/workboard/workboard.types.ts:30`;
  `src/renderer/app/features/workboard/needs-you-sources.ts:99-105`;
  `src/renderer/app/features/plan-queue/components/plan-queue-item-list.component.ts:48-51`;
  `src/main/plan-queue/plan-queue-step-landings-store.ts:1-15`.

### 34. One Start box, and start from anywhere (M)
- **Today:** starting a queue job means a form that asks for a "Parent session". Scheduling means a page with 36
  inputs. A keep-going goal is started by typing `/goal`, or by dropping a plan file on a chat with "keep
  going". Harness has no global hotkey, no menu-bar icon and no link that opens it.
- **Change:** one Send button with four choices: Do it now, Add to the queue (Harness writes the short plan),
  Keep going until done, Repeat. A hotkey opens a small entry box from anywhere, and `harness://` links open a
  draft.
- **Learned from:** t3code's prompt links ("Links never auto-send"); Hermes's desktop quick-entry box.
- **Near:** December's V5 (plan 08 Step 8, built) moved three of the new-session row's nine controls into a
  "Session options" panel. This adds no control to that row: the four choices sit on the one Send button.
- **Adds a step for you?** No.
- **Evidence:** `src/renderer/app/features/plan-queue/components/plan-queue-start-form.component.html:3`;
  `rg -c "<input|<select|<textarea" src/renderer/app/features/automations/automations-page.component.html` = 36;
  `rg "globalShortcut|new Tray\(|setAsDefaultProtocolClient|open-url" src/main` returns nothing; t3code
  `docs/user/prompt-links.md:5`; hermes-agent `apps/desktop/src/store/quick-entry.ts`;
  `claude_dec-todo.md:720-722`; `docs/plans/2026-12-06-dec-08-one-name-less-on-screen_plan.md:5,7,252-254,267-271`
  (V5, built; its commit on main is in the pin's history).

### 35. Find anything (S; L for everything said)
- **Today:** two finders exist. Cmd+K, on every screen, finds commands, pages and settings by name. "Find
  session" (Cmd+O) finds live, past and archived sessions by name, folder and the first and last thing you
  typed. The Find bar searches everything said, but only in the chat that is open. A search of old chats is
  also built, and no screen calls it; it matches five short excerpts saved from each chat, not everything
  said in it.
- **Change:** one box. Cmd+K gains groups for sessions, queue jobs and scheduled runs beside its pages and
  settings. Searching everything said in every old chat is the larger part, and it needs a new index.
- **Near:** October's Phase 5 chose the first-and-last-prompt match, called full-text search of every message a
  large job, and left it to "a later search item", along with retiring the hidden Chat Search page and merging the
  History sidebar. This item takes up the search only, and keeps October's size for it. An index of the words in
  sessions was built before. By July it had grown to about 7.8 GB, some 70 times the text it covered, nothing read
  it, and it was retired on 12 July. The plan that retired it left a replacement out "unless James asks for it"
  and said what kind it should be: a full-text index over the session text Harness still stores, under a new plan.
  That text is still kept, about 960,000 pieces for about 21,000 sessions on 19 December; how much of each old
  chat it holds is the first thing to check.
- **Adds a step for you?** No.
- **Evidence:** `src/renderer/app/features/commands/command-palette.controller.ts:42-46,69-87`;
  `src/renderer/app/features/commands/palette-destinations.ts:11-27`; `src/renderer/app/app.component.html:99`;
  `src/shared/types/keybinding.types.ts:272-279,415-419`;
  `src/renderer/app/features/sessions/session-picker.controller.ts:32-33,69`;
  `src/renderer/app/core/state/history.store.ts:372,415,430` (definitions with no caller);
  `src/main/history/history-manager.ts:849-856`; `src/main/history/transcript-snippet-service.ts:7-8`;
  `src/renderer/app/features/chat-search/chat-search-page.component.ts:51`;
  `src/renderer/app/features/instance-detail/transcript-find-bar.component.ts:15-34`;
  `docs/plans/2026-10-10-oct-phase5-later_plan.md:215-219,2290-2291`;
  `docs/plans/2026-11-03-oct-parked-followups_plan.md:243`;
  `docs/_archive/plans/2026-07-12-rlm-search-index-retirement-plan_completed.md:15,20,22-23,26,44-47,226-230`;
  `src/main/persistence/rlm/rlm-migrations-041-045.ts:24-28` (commit `eca0b78d2`, 12 July); `rlm.db`
  `context_sections` (961,424 rows at 01:25 UTC on 19 December, 140,077 of them of type `conversation`, the oldest
  from 8 April) and `context_stores` (20,977).

### 36. The phone as a remote control (M)
- **Today:** phone pushes are not set up on this Mac: three of the four Apple push details are empty, as
  December's V9 noted, so none is sent. The home-base plan records the phone as paired with the second Harness on
  the test Mac too, and leaves the same push key to you. Once set up, the code sends a session's push to every
  phone of the person that session belongs to (for your own sessions, each phone you have paired), whether or not
  you are at the Mac. It has about ten kinds of phone alert, and no setting chooses between them. An approval push
  already carries Approve and Deny buttons, which open the app; a question's options are not on it. Inside the app
  a waiting question's options are already buttons, and a tap answers it. Desktop notifications have no buttons.
  The phone's Plan Queue screen can pause, resume or cancel a run and answer a job's question; it cannot resume or
  discard a set-aside job, and it does not show what a job landed.
- **Change:** first set pushes up (the Apple push key comes from your Apple developer account, so that step needs
  you). Then hold "finished" pushes while you are active at the Mac; choose on the phone which kinds it gets; put
  the options of a one-question ask on the notification as buttons, and let a button answer without opening the
  app (an option whose text could hold a command or a file path shows as its number only); clear a push once it is
  answered anywhere; show "reply with a number" lists as buttons; open the phone on the morning view. Approve and
  Deny open the app on purpose today: the phone must be unlocked first, and a tap that cannot be delivered can
  then show how to recover. A button that answers in the background has to keep both.
- **Learned from:** jean (no push while the desktop reported activity in the last few minutes, and "The push is
  not sent later"; numbered replies become buttons). agent-orchestrator (a 75-second "at the desk" lease).
  opencode (a notification's buttons answer it "without bringing the app forward").
- **Near:** December's V9 covers notices on the Mac and leaves the phone as it is; this is the phone half. It
  makes no model call (the buttons are read from the reply's own numbered list), so it is not the rejected
  "follow-up suggestions". October's rule for alerts stays: an alert names the session and the tool, never a
  command or a file path, because those can hold secrets and show on a lock screen. With two Harnesses pushing to
  one phone, holding a push while you are at this Mac and clearing one answered elsewhere have to work across
  both, and the home base cannot see whether you are at this Mac. One route already has the buttons: a session
  relayed to a Discord chat posts its questions there with Approve, Deny and up to four option buttons, and a tap
  answers without opening Harness or its phone app. A question answered elsewhere stays in the chat with its
  buttons, and a late tap is told the request is no longer waiting. It was built late on 22 July, an hour after
  the channel's last stored message, so nothing in the records shows it used; its check is the open Discord
  sitting of item 42. Decision 5 (a) takes that route off the screen; this item builds the same on the phone app's
  own notifications, and adds the clearing.
- **Adds a step for you?** One, once: the Apple push key.
- **Evidence:** `src/main/mobile-gateway/mobile-apns-sender.ts:194-204`;
  `src/main/mobile-gateway/mobile-gateway-push.ts:47-68,87-105` (a push goes to one person's phones) and
  `:245-428` (the kinds of alert); `src/main/channels/channel-prompt-bridge.ts:1-22,40` (first commit `038265886`,
  at 23:47 UTC on 22 July; `channel_messages` ends at 22:47 UTC that day), built at
  `src/main/channels/channel-message-router.ts:209`; `src/main/channels/channel-prompt-bridge.ts:132-136` (a
  question answered elsewhere is only forgotten), `:370,526-547` (the message is edited only when the answer came
  through the chat) and `src/main/channels/channel-message-router.ts:1986-1994` (the reply to a late tap);
  `apps/mobile/src/app/features/approval/approval-sheet.component.ts:18-23,127-137,382-385` (the phone app's own
  option buttons, since commit `769844629`, 1 June), answered through
  `src/main/mobile-gateway/mobile-gateway-instance-routes.ts:493-499`;
  `docs/plans/2026-09-27-livetest-human-external-residuals_livetest.md:256-258`; the four text `mobileGatewayApns`
  settings (three are empty; no value was read; a fifth is an on/off switch) and two paired phones, neither with a
  push token; `claude_dec-todo.md:756`; `apps/mobile/ios/App/App/AppDelegate.swift:23-45`;
  `src/main/notifications/notification-service.ts:72`;
  `apps/mobile/src/app/features/plan-queue/plan-queue.component.ts:28-30`, `plan-queue-detail.component.ts:32-41`;
  jean `src/lib/desktop-activity.ts:1-11`, `docs/developer/push-notifications.md:41,48`,
  `src/components/chat/inline-question-utils.ts:1-10`; agent-orchestrator
  `backend/internal/attention/tracker.go:1-22`; opencode
  `packages/desktop/features/notifications/src/actions.rs:1-7`;
  `docs/decisions/rejected/ui-and-product-scope.md:5-8`; `src/main/notifications/attention-notices.ts:25-36`;
  `docs/plans/2026-10-10-oct-phase3-calm-screen_plan.md:134-140`;
  `docs/plans/2026-11-14-keep-working-while-mac-away_plan.md:242-244`;
  `docs/specs/2026-11-13-keep-working-while-mac-away_spec_planned.md:114-116`.

### 37. Colours and text sizes that can only improve (M)
- **Today:** the written standard says never to hard-code a colour. The screen code has 504 hard-coded white
  overlays, and 2,659 hard-coded text sizes against 254 that use the shared size. The one colour check always
  passes by design.
- **Change:** make both counts part of the normal checks so they can only fall, recorded by folder as the
  hover-text check's record is, and lowered by the landing step of December's plan 10 (its Step 2, built on 19
  December and waiting for its review as this was written). Then bring them down with an "improve a number" goal
  (item 28), starting with the pages you actually open.
- **Near:** three counts are already held this way: hover text (since October), raw error messages (since
  November) and file length. October found that one shared record collides when several queue jobs run at once, so
  the hover-text record is split by folder and an out-of-date record only warns. December's plan 10, Step 2 (built
  on 19 December; at 09:30 UTC that day it was waiting for its independent check and was not on main) makes a
  landing lower the record by itself, under December's rule that such a check "must not fail a job for improving
  things". An earlier list asked for the colour check as one that fails; it was built in June as advice only.
- **Adds a step for you?** No. It is one more check a job's work can fail.
- **Evidence:** three counts over `src/renderer`, each piped to `wc -l`:
  `rg -o "rgba\(255, ?255, ?255" src/renderer` = 504;
  `rg -o "font-size:\s*[0-9.]+(px|rem|em)" src/renderer` = 2,659;
  `rg -o "font-size:\s*var\(" src/renderer` = 254.
  Also `docs/shell-component-standards.md:19`; `scripts/lint-colors.js:9` (first commit `37f308aca`, 3 June) and
  `docs/_archive/claude2_todo.md:282-284`; `scripts/remote-checks/checks.js:31-32`; `scripts/ui-hints/baseline/`
  (four files, one per folder; first commit of the check `0c4b7de7a`, 23 October);
  `scripts/visible-error-ratchet.spec.ts:31-42` (first commit `9f7be3041`, 7 November);
  `scripts/check-ts-max-loc.ts:1-16`; `claude_oct-todo.md:817`; `claude_oct-2-todo.md:910-918`;
  `claude_dec-todo.md:803-804`; `docs/plans/2026-12-06-dec-10-help-where-the-work-is_plan.md:5,117-119`.

### 38. A shorter menu sooner (S)
- **Today:** the Tools menu lists twelve groups; their pages, about 50 in all, are tabs inside them, and Cmd+K
  finds any page by name. The page-visit count built this month shows 55 visits in its first eight days, to seven
  of those pages: the Plan Queue 22 times and Settings 17. The one-time offer to move unused pages under "More"
  (December's V1, built) is not due until about 8 February 2027. A second private count, kept for the tips,
  already records each command you run and a few things done on the sessions screen; it does not count visits to
  that screen.
- **Change:** make that one offer after four weeks of counting (about 7 January) instead of 60 days, so the menu
  becomes the short list a month sooner. Count visits to the sessions screen as well: the page counter covers menu
  pages only, and the tips counter records actions there, not visits. The dated check in December plan 08 that
  waits for the 60 days moves with the offer.
- **Near:** December's V1 counts for 60 days and then asks you once ("Move under More" or "Leave them").
  October's parked "Everyday / Full" follow-up asked for two to four weeks of counts before deciding which
  pages are everyday. This asks the one question at four weeks; it does not drop it. It is also not the
  rejected "menu that rearranges itself": one planned change, fixed afterwards.
- **Adds a step for you?** No new one. It is the one click December's V1 already planned, sooner.
- **Evidence:** `src/renderer/app/shared/control-surface/page-visits.service.ts:22,99-108`;
  `src/renderer/app/shared/control-surface/navigation-hubs.ts:17-34` (51 pages in 12 groups, some hidden);
  local-storage key `page-visits:v1` (counting began on 10 December; a reviewer re-read the whole count);
  `claude_dec-todo.md:679-680`; `src/renderer/app/shared/tips/feature-usage.service.ts:19-30`;
  `docs/plans/2026-12-06-dec-08-one-name-less-on-screen_plan.md:394`;
  `src/renderer/app/features/dashboard/sidebar-nav.component.ts:3,40-41`;
  `src/renderer/app/features/commands/palette-destinations.ts:11-27`;
  `docs/plans/2026-11-03-oct-parked-followups_plan.md:69-88`.

### 39. A pinned live report for long work (M)
- **Today:** no job can pin a report; what a job shows is fixed. A queue job's row has its round and what it
  spent, and a run's row its spend and the average cost of a merged job (item 7). A scheduled job's panel has its
  schedule, next run, last run and status. Loops have a fixed scorecard of a few figures worked out from Harness's
  own records, shown when a past run's row is opened (since October), and a strip of figures on a running loop.
- **Change:** a long job, a goal or a scheduled job can pin one small report: a few numbers, a table and links,
  built from Harness's own records and refreshed with no model. It shows on the job's card and in the morning
  view. Reports only; no framework for custom widgets.
- **Learned from:** openclaw kept its plain reports and removed its older widget format and its Workspaces
  feature. CodePilot pins a chat answer as a card that refreshes from a named data source.
- **Near:** July's two lists proposed the larger version, panels that an agent builds and pins, from the same two
  projects. The first list's plan, which your review of 13 July approved, dropped it ("Revisit only on demand").
  The second's, of 30 July, parked it until Harness had a safe way to show agent-made pages, to be reopened only
  by a new dated plan. This item needs none: it shows only figures Harness already holds, in Harness's own layout.
- **Adds a step for you?** No.
- **Evidence:** openclaw `docs/web/dashboards.md:427-449`; CodePilot `docs/insights/dashboard-generative-ui.md`,
  `src/lib/dashboard-store.ts`; `docs/fable_todo_2_completed.md:92,985-986`;
  `docs/_archive/fable_todo_completed.md:197-198,596,796-797`;
  `docs/_archive/plans/2026-07-13-fable-implementation-plan_completed.md:74,80`;
  `docs/plans/2026-07-30-sibling-audit-round2_plan_completed.md:4-7,772-774,787-788`;
  `src/main/orchestration/loop-scorecard.ts:11` (commit `06201b4b0`, 15 October), shown at
  `src/renderer/app/features/loop/loop-past-runs-panel.component.ts:191`;
  `src/renderer/app/features/loop/loop-control.component.html:97-106`;
  `src/renderer/app/features/plan-queue/components/plan-queue-item-list.component.html:13-16`,
  `src/renderer/app/features/plan-queue/components/plan-queue-run-list.component.html:35-36` and
  `src/renderer/app/features/automations/automations-page.component.html:653-661` (the fixed figures on a job's
  row, a run's row and a scheduled job's panel).

### 40. "Ask Harness" (M)
- **Today:** a Side chat panel and Quick ask already sit beside a session, and any session can read status and
  change settings through the tool agents use. Neither is on other pages or knows what you are looking at. One
  page comes nearer: the Plan Queue page starts the Set aside agent, a session briefed on that page's set-aside
  jobs, which acts on each and leaves you only the decisions too big to make for you.
- **Change:** a chat docked at the side that knows which page and row you are looking at. It can read status and
  change settings through the tool agents already use, so "why did this job not run last night?" and "turn that
  on" are one question each. Changes that are always yours (money, deleting, sign-ins) still ask.
- **Learned from:** openclaw's "Ask OpenClaw" panel for setup and repair.
- **Near:** December plan 10 Step 20 writes the help for the parts that run by themselves; this would read it. The
  name is taken: "Ask Harness" is already the wording in the phone app's box for starting a session, so this needs
  another name or that box does.
- **Adds a step for you?** No.
- **Evidence:** `src/renderer/app/features/side-chat/side-chat-panel.component.ts:64`;
  `src/renderer/app/features/instance-detail/ask-aside-menu.component.ts:1-6`; openclaw
  `docs/web/control-ui/panels.md:31-37`; `docs/AIO_MCP_CLI.md`;
  `src/main/plan-queue/plan-queue-set-aside.ts:1-12`;
  `apps/mobile/src/app/features/new-session/new-session.component.html:91`.

## F. More power and upkeep

### 41. One "start work" tool for agents (M)
- **Today:** an agent can start a helper, a queue run, a scheduled job, a session on another computer (choosing
  its provider and model, and able to wait up to two minutes for the result) or a trial chat on an account it
  names, each through a different tool. A helper request cannot name the account or wait for its result in the
  same turn, and no tool starts a goal. Since 1 December a live-check worker has a sixth way of its own: four
  tools that start, read, message and remove up to two throwaway test sessions, each answered in the same turn.
  They were built because a queue worker may not start a helper, and a helper request is answered on a later turn.
- **Change:** one tool in place of the first five ways: the task, the provider and model, the account, which
  computer, wait or not, and as what (a helper, a queue job or a goal). It returns the final answer and where the
  full output is. The existing limits stay, and so do the live-check tools, which are narrow on purpose (two
  sessions at a time, and only the worker's own).
- **Adds a step for you?** No.
- **Evidence:** `src/main/mcp/loop-cli-contracts.ts:4-8`; `src/main/instance/instance-orchestration.ts:269-301`;
  `src/main/orchestration/orchestration-protocol.types.ts:47-68` (a helper request has no account field and no way
  to wait); `src/main/mcp/orchestrator-tools-mcp-forwarder.ts:132-189,201-232` (`run_on_node`, and
  `read_node_output` with a `waitMs` of up to 120,000); `src/main/mcp/orchestrator-tool-copy.ts:15-16`;
  `src/main/mcp/orchestrator-account-trial-tools.ts:16-27` (commit `274978688`, 27 November);
  `src/main/mcp/orchestrator-tools-rpc-server.ts:129-130` (the cut-down tool set leaves out `run_on_node`,
  `exec_on_node` and `account_trial`); the live-check tools:
  `src/main/mcp/plan-queue-livetest-child-tools.ts:5-12,28-45`,
  `src/main/plan-queue/plan-queue-livetest-child.ts:1-30,47`, `src/main/mcp/plan-queue-tools.ts:152,422-423`,
  `docs/plans/capability-c1c9b893-3916-4e9a-afe1-4d10fc5b4f2c_plan_completed.md:47,53,57-59` (commit `5a9b4bb04`,
  1 December).

### 42. Use or retire what nobody uses (S; Decision 5)
- **Today:** workflows have run nine times ever, last on 21 October. Campaigns have no rows. Webhooks have no
  routes and no deliveries. The listener dates from April and was wired up in July, with a panel on the
  Automations page; it passed its live check in a test copy on 24 July, and it listens on this Mac only, so an
  outside service needs a public web address to reach it. The chat channel's last message was 22 July; all 115
  stored messages are Discord's, and WhatsApp has none. Six learning tables are empty, among them the three
  Harness would choose a helper's model from (item 7).
- **Change:** under Decision 5 (a), it comes off the screen now, all but webhooks (the "Learned Patterns" and
  "Strategy Suggestions" cards on the Learning database page, and the Discord & WhatsApp page with the Settings
  tab of the same name), and that page's two open checks close as "won't complete". After 60 more unused days the
  code goes: the code behind the two cards (and January's prompt-testing engine and prompt enhancer, which work
  from the same empty tables and which nothing calls; item 5) and the chat channel's, and with them the code of
  Workflows and of observation memory. One Advanced setting that nothing reads goes too ("Gate agent-written
  memories from instructions"; item 2 keeps the rule it states). Campaigns' code does not go with them. It starts
  and lands its work through the old loop engine, December's list put its removal with that engine's, and item 26
  keeps that engine for folders the queue cannot take. Under Decision 5 (b) the Discord & WhatsApp page and tab,
  with their code, are left until those two checks are run or you close them. Under Decision 5 (c) the webhooks
  panel on the Automations page comes off now as well, and the webhook code goes with the rest. The rest of the
  Learning database page stays whichever you choose: it browses the context stores that sessions write every day
  and query on most (about 4,800 new stores since 4 December). Item 2 replaces the empty learning tables.
- **Near:** December's V1 already took Campaigns and Workflows out of the menu. October's Decision 9 switched
  observation memory off and hid its page "until it earns its place"; under Decision 5 (a), (b) or (c), item 2
  takes that place and observation memory's code goes with the rest. Both steps have been chosen before: hiding
  Training Data and Instance Messaging from the menus was a default in October's Phase 5 plan that you let stand,
  and on 8 November you said yes to deleting them (done on 26 November). Webhooks are left out of (a) because your
  recorded answers say keep. On 6 July a review of code that nothing could reach asked whether to wire up or
  delete 13 parts, webhooks among them, and the record reads "RESOLVED by James 2026-07-06: WIRE all 13". You
  asked then for Harness to suggest a webhook job when the same prompt keeps following an outside event, and that
  is built too. On 13 July you chose "webhook-triggered automations only" as the way a ticket starts work; it was
  built, and its live check passed on 24 July. The app you use has no route, and with none the webhook listener is
  not started. Your November plan has Harness ask Linear instead, once a minute while a ticket run is active, and
  leaves Linear's own webhooks out: "They need a public address on the Mac. Tailscale Funnel could reopen this if
  James wants it later." The Discord & WhatsApp page has a choice of its own because two open live-check files
  still wait on you there: a ten-minute sitting with the Discord bot from your own Discord account (its checks
  come from the Discord live test of July), and a WhatsApp pairing. That chat channel is also the one place where
  a question's options already reach your phone as buttons on the message itself, so a tap answers without opening
  Harness or its phone app; inside the phone app they are buttons too, once it is open (item 36). Your two
  recorded words on them differ. On 9 December the queue recorded your answer that you would do the pairing "when
  asked", with an agreed test account and recipient; it was one of twenty answers recorded within three minutes.
  Another live-check file had asked you to provide or approve a test Discord or WhatsApp channel, and it records
  your ruling of 18 December: drop that part, and "No Discord or WhatsApp test account will be made". Decision 5
  (a) follows the later word. That ruling was given on another check and does not by itself close these two (the
  Discord sitting uses your own account), which is why (b) is there. One more Discord matter is yours and still
  open: December's Decision 9.1, replacing two Discord bot tokens that sit in plain text in a file in the
  workspace folder. If the page is retired, a bot Harness no longer runs needs its token revoked, not replaced.
  One of the two is labelled "Orchestrator"; the file was not opened, so which bot is Harness's is not confirmed.
- **Adds a step for you?** One answer, once: Decision 5.
- **Evidence:** `rlm.db` `workflow_executions` (9), `webhook_routes` (0), `webhook_deliveries` (0),
  `channel_messages` (115, every one with `platform` `discord`: 24 inbound to 2026-07-22 and 91 outbound to
  2026-05-31); `loop-mode.db` `campaigns` (0);
  `src/renderer/app/shared/control-surface/control-surface.registry.ts:52,54,62,84,94`;
  `src/renderer/app/features/settings/settings-navigation.ts:230-232` (the Settings tab with the same name);
  `src/renderer/app/features/automations/automation-webhooks-panel.component.ts`;
  `docs/plans/2026-10-20-oct2-decisions-for-james_completed.md:86-92`;
  `docs/plans/2026-10-10-oct-phase5-later_plan.md:128,227-229`;
  `docs/plans/2026-10-11-oct-followups_plan_completed.md:31`; commit `6426f8862` (26 November);
  `src/renderer/app/features/rlm/rlm-page.component.ts:47-50,90,110,569` (the page is the "Context Manager"; the
  two cards are filled through `src/main/ipc/learning-ipc-handler.ts:209,231`); `rlm.db` `context_stores` (4,849
  created from 4 December to the pin) and `rlm_sessions` (56 sessions ran 392 queries in that time; stores were
  created on all 15 days, and no session started on 8 December ran a query);
  `docs/plans/2026-09-27-livetest-human-external-residuals_livetest.md:242-249,1543,1710` (RES-008, open);
  `docs/plans/livetest-backlog.md:563`;
  `docs/plans/2026-10-25-dependency-audit-remediation_livetest.md:20-22,50,70,76-81`; `loop-mode.db`
  `plan_queue_items.answer` of job `4b510bf0` (answered at 12:39 UTC on 9 December; the records do not say whether
  on the page or through a chat; `plan_queue_item_events` has 20 moves out of `needs-answer` between 12:38:08 and
  12:40:43 UTC that day); `docs/plans/2026-10-10-oct-phase0-confirmed-fixes_livetest.md:237-240` (the 18 December
  ruling, written into the file by another session; the question it answers, as put on 17 December, survives in
  that session's copy,
  `_scratch/setaside-2026-12-18/before/2026-10-10-oct-phase0-confirmed-fixes_livetest.md:235`);
  `src/main/orchestration/campaign-coordinator.ts:3-4,9,51,53` (a campaign starts and cancels its loops through
  the loop engine), `src/main/orchestration/campaign-worktree-landing.ts:37-47` (and lands through that engine's
  working-folder code) and `claude_dec-todo.md:461,465` (campaigns as a way into that engine, removed with it
  under the option you did not choose); `claude_dec-todo.md:923,1079` (Decision 9.1); the July answers on
  webhooks: `docs/_archive/plans/completed/dead-code-audit-fix-plan-2026-07-06_completed.md:94,96,100,113,150`,
  `docs/_archive/plans/2026-07-13-fable-implementation-plan_completed.md:80,86,221-225`,
  `docs/_archive/plans/2026-07-13-fable-ws5_livetest_completed.md:55-58,67,73,97,101,106` (run on 24 July against
  a test copy), `src/main/webhooks/webhook-suggestion-service.ts:29-42`, `src/main/webhooks/webhook-server.ts:77`
  (first commit `763d1f658`, 28 April; the panel and the suggestion service came with `9a204d7ae`, 7 July),
  `src/main/ipc/handlers/webhook-handlers.ts:28-30`,
  `docs/plans/2026-11-03-plan-queue-autonomy-and-linear_plan.md:891,1804-1805`; `docs/DISCORD_CHANNELS.md` (the
  chat channel's user document, which would go with its page).

### 43. Provider features to try when they settle (S each)
- Claude Code "mods": a plugin whose hooks run inside Claude itself. Harness already puts hooks of its own into
  Claude that answer its permission questions, and has a small model for the same job, built and switched off.
  December's list looked at that model and did not propose switching it on: with approvals automatic, almost
  nothing reaches it. So the trial is only whether the plugin form can do something those hooks cannot.
- Claude Code can now subscribe to events from MCP servers (an opt-in beta), which could wake a waiting session
  with no timer. Harness already brings a session back with no timer when what it waits for is something Harness
  tracks (a background command, a helper, the end of a queue run), and December's Q8 (plan 06 Step 7, not started)
  does the same for outside work with a background command. The trial is worth its hour only if a server would
  announce something neither can see.
- Copilot "decision models": cheap yes, no, pick-one and score answers with probabilities. Harness's own small
  scoring and pick-one calls already go to a local or cheap model through one routing layer, and the carry-on
  judge is pinned to the one model that met its safety marks on 15 November, so another judge would have to be
  scored the same way first.
- One-hour trials each. Nothing is built until one proves out.
- **Adds a step for you?** No.
- **Evidence:** claude-code `mods/README.md:1-6`, `CHANGELOG.md:128`; copilot-sdk `CHANGELOG.md:10-17`;
  `src/main/cli/adapters/claude-permission-hooks.ts:9-34`, passed to Claude at
  `src/main/cli/adapters/claude-cli-argv-builder.ts:113-114,254-256`;
  `src/main/cli/hooks/defer-permission-hook.mjs:1-17,79-101`;
  `src/main/security/approval-adjudicator.ts:1-17,313-316` and `src/shared/types/settings-defaults.ts:445` (off,
  and off in `settings.json`); `claude_dec-todo.md:1184`;
  `docs/decisions/rejected/provider-and-account-policy.md:49-53`;
  `src/main/instance/instance-async-work-continuation.ts:16-30`;
  `src/main/plan-queue/plan-queue-parent-messenger.ts:93-96`; `claude_dec-todo.md:471-478` (Q8) and
  `docs/plans/2026-12-06-dec-06-questions-errors-blockers_plan.md:186-201`;
  `src/shared/types/auxiliary-llm.types.ts:1-20`; `src/main/session-watcher/watcher-judge-options.ts:10-15`.

### 44. About 500 swallowed errors in three days, nearly all from the Copilot connection (S)
- **Today:** in the 76 hours of logs to 18 December, Harness recorded 388 failed writes to a stream that had
  already closed, all from the Copilot connection, and about 110 broken-pipe errors (each logged twice), nearly
  all from it too. Of the 388, 287 came within two seconds of a refresh of the model lists, and most are exactly
  ten minutes apart. Another part logged 97 failures to save a pending approval that was already saved. Harness
  carries on, but the noise would hide a real fault.
- **Change:** Harness already stops the Copilot connection after each listing of the models, so the first job is
  to find why a write still follows that stop. And make the approval save skip what exists.
- **Near:** errors of this kind were written down at least twice before and never filed. October's startup-delay
  plan, finished on 13 October, left "fixing Copilot `EPIPE` errors" out of its scope as a separate observation. A
  live check run on 27 October wrote down a broken-pipe error and other errors that nothing caught, at startup, as
  "observed, not reproduced, not filed", without saying what raised them.
- **Adds a step for you?** No.
- **Evidence:** `logs/app.log*`, 15 December 14:39 to 18 December 18:50 UTC: `ERR_STREAM_DESTROYED` 388 lines, all
  "Unhandled rejection" with `copilot-sdk` in the stack, 287 within 2 s of a "models refreshed" or "catalog
  rebuilt" line, 241 of the 387 gaps between them 10 minutes; `EPIPE` 217 lines (110 uncaught exceptions, 107
  unhandled rejections, 214 naming Copilot); `src/main/providers/cursor-copilot-cli-discovery-service.ts:33`;
  `src/main/index.ts:450-455`; `src/main/app/cross-project-initialization-step.ts:99`;
  `src/main/cli/adapters/copilot/copilot-live-model-list.ts:97-102`, reached from
  `src/main/cli/adapters/copilot-cli-adapter.ts:1114-1115`;
  `src/main/orchestration/durable-approval-store.ts:146-164` (a plain insert);
  `docs/plans/2026-10-13-evidence-startup-delay_plan_completed.md:5,56,234`;
  `docs/plans/2026-10-18-mimo-startup-login-warning_livetest_superseded.md:24,64-66` (the run of 27 October). The
  cause is read from timing and stack, not reproduced.

### 45. Account moves: pass Claude's new flag before it bites (S)
- **Today:** Claude Code now stops a session that a program runs for it, which is how Harness runs Claude, from
  continuing a chat that belongs to another account (rolling out), unless a flag allows it. Harness's move to
  another account at a usage limit relies on exactly that, and passes neither the flag nor the setting. If the
  resumed session does not hold, Harness already starts a fresh one and sends the chat into it (September's
  account-pools choice), so by the code a refusal would cost a replay and the helpers that were running, not the
  move. Three days of logs show 34 account moves, 30 of them at a usage limit: 16 carried on by resuming and 18 in
  a fresh session. Eleven of the 18 followed a resume that did not hold, each in a session under half a minute
  old, so most likely with nothing yet saved to resume. No log line names the flag or says a chat belongs to
  another account, though I do not know the words a refusal would use.
- **Change:** pass the flag whenever a session runs on a pooled account. The live check written for this (a resume
  under another account continues) needs a second Claude sign-in on a test copy, which you have ruled out
  ("Near"). So judge the change on the real moves: the logs already record each account move and whether its chat
  was resumed or started afresh.
- **Near:** in November an account move was changed from continuing a copy of the chat to resuming the chat
  itself, to keep the helpers that were running; the flag is the fix that keeps that choice. The live test is the
  third check of November's usage follow-ups: it forces a move between two signed-in Claude accounts, and it has
  never run because the test copy has one. On 14 December you ruled that checks needing a second Claude account
  signed in to a test copy will not be run, and that the sign-in is not to be asked for. That ruling is written in
  four other live-check files; this check's file still asked you for the sign-in on 17 and 18 December (item 9).
- **Adds a step for you?** No. The open check needs a second Claude sign-in on a test copy, which you ruled out on
  14 December, so this item does not ask for it.
- **Evidence:** claude-code `CHANGELOG.md:683` (and the narrower `:289`; both name `claude -p`, and Harness starts
  Claude with its long form, `--print`, at `src/main/cli/adapters/claude-cli-argv-builder.ts:175`); the search
  `rg "allow-account-switch|DISABLE_ACCOUNT_DIALOG" src` returns nothing;
  `src/main/providers/account-pool/claude-profile-seed.ts:1-9`; `logs/app.log*`, 15 December 22:02 to 18 December
  23:57 UTC (34 account moves, all Claude: 30 "Account failover finished", every one "switched", and four "to
  another account" lines from Harness's other handlers; each has a "Runtime change applied" line, 16
  `native-resume` and 18 `replay`; 11 "Failed to spawn with resume" lines, each "Native resume did not stabilize"
  and each 3 to 24 seconds after its session's first line);
  `src/main/instance/lifecycle/runtime-reconciler-plan.ts:97-109`;
  `src/main/instance/lifecycle/runtime-reconciler.ts:483-487,538`;
  `src/renderer/app/features/settings/provider-accounts-tab.component.html:331-333`;
  `docs/superpowers/specs/2026-09-13-provider-account-pools_spec_completed.md:3,120-123,437`;
  `docs/plans/2026-11-12-usage-burn-followups_plan_completed.md:5,7,52-58`;
  `docs/plans/2026-11-12-usage-burn-followups_livetest.md:14-18,78-84,103-108,489`;
  `docs/plans/2026-10-27-automation-account-rules_livetest.md:3-5`,
  `docs/plans/2026-11-14-livetest-capability-repair_livetest.md:7-10`,
  `docs/plans/2026-10-17-claude-signout-failover-and-hardened-login_livetest.md:9` and
  `docs/plans/2026-11-14-livetest-existing-blockers_livetest.md:7` (the ruling of 14 December);
  `docs/plans/2026-11-12-usage-burn-followups_history.md:124-126`.

## Considered and not proposed

- **Switching on the built self-updater now.** December's Decision 4 was "not yet": as built it waits until
  nothing is running, and here something always is. What would unblock it is jobs that survive a restart, as in
  jean (each turn runs in a separate process that outlives the app). The measured need is small so far: three days
  of logs show one restart, in the middle of a night run. All nine open runs were paused two minutes before the
  app quit and resumed after it came back, each recorded under your name, so about five minutes of work stopped.
  Revisit with that December decision's dated count.
- **Raising the carry-on level.** December's Decision 8 kept it: in 20 days the higher level would have sent
  eight more carry-ons, and after five of those you had something else to say. You typed a bare go-ahead 93
  times in 15 days, but the stops before them have more than ten different causes, and the largest (21, "asked
  before an outward step") is yours by rule.
- **A default answer when a question waits too long.** Already rejected, and its reopening condition (a question
  whose first option needs neither your authority nor your hands) is not met.
- **A nightly "dreaming" memory job.** openclaw removed theirs on 17 December. Anthropic's November 2026 post on
  agent memory reports real gains and also the traps: a wrong note that led to three failed attempts, and one
  model's 413 note files doing worse than another model's nine. Item 2 writes lessons at the time, from checked
  outcomes, instead.
- **Harness writing its own skills.** Only ten skill uses are on record. A 2026 benchmark found curated skills
  added 16.6 points while skills the agent wrote for itself did not help. Hermes found one-shot runs wasted effort
  on it (skill text was 34% of what its tools returned). Lessons first.
- **Choosing models automatically from past results.** See item 7.
- **A second reviewer on risky changes.** A 2026 study that oh-my-opencode-slim's design notes rely on (one
  author, not peer reviewed) measured that two different models share only 37 to 46% of their findings, so a
  second one would find more. With 61% of jobs failing their first check already, fix what the reviewer flags
  (item 3) first.
- **More work on landings blocked by other files.** The records hold 90 jobs set aside for it, all created
  between 20 September and 11 November and all since discarded. No job created since 8 December is set aside
  for that reason.
- **More chat channels, plug-ins, shared or hosted use.** Out of scope for one user on one Mac.

## What was not checked

- **Three second opinions from other providers were not run.** Harness refused to start them at its session limit
  (item 16), so every researcher and reviewer was a Claude session.
- **The outside claims:** 14 were fetched again. Eleven held. One held in part: the benchmark behind
  "self-written skills did not help" confirmed the gain from curated skills, and not the researcher's exact
  figure for self-written ones. One had the right figure and the wrong source: the share of findings that two
  models have in common comes from a one-author study that oh-my-opencode-slim's notes quote, not from that
  project, and a reviewer caught it. One did not hold: a researcher's claim that Factory "replaced" its
  Missions with Workstreams is not on Factory's own site, so item 30 quotes only what the site says.
- **No screen was looked at in a running app.** Your rule keeps agents off this Mac's screen, so section E comes
  from the code and the counts.
- **The home base on the test Mac was not looked at.** Every count is from this Mac's records. What the second
  Harness has run since its five jobs moved is not in them.
- **The phone app was read, not run.**
- **Your earlier decisions were looked for by search, not by reading every file.** The large open plans were read
  by their Status, step headings and keywords. Most closed plans and all history files were not read, and of the
  live-check files (137 open and 140 closed) only the part headed "James's decision" was, in 19 of them. A
  decision written anywhere else could be missed, and reviewers found two that way, both for item 42: the two open
  Discord and WhatsApp checks (second round), and your 18 December ruling on test accounts for the same two
  channels, written as one line inside another check (third round). After that, every line that a search finds for
  a decision dated 18 or 19 December was read, and every "James decided" line dated in December; one more touched
  this list (the five paused loops, item 26). Then two fresh helpers searched, for every idea, whether Harness
  already has it and whether you had already decided it: the code at the pinned commit, the lists and plans back
  to the spring (the archive included), the rejected ideas and the answers recorded on queue jobs. They found 39
  places (18 in the first half of the list, 21 in the second) where an idea missed something already built,
  proposed or decided, and each is now written into the item or decision it touches. All seven decisions changed
  their wording because of it, and one changed its recommendation: Decision 5 no longer retires webhooks. That
  search was by keyword too. July's two lists and the archive were not read through, the 316 answers recorded on
  queue jobs were searched by subject words and not read one by one, and no chat was read, so a decision you gave
  only in a chat, which nobody wrote into a plan, a list or a live-check file, is not in it.
- **No saving is promised for items 1 to 3.** None of the projects they come from has published a controlled
  before-and-after. Item 4 is how Harness would measure its own.
- **Not traced:** which of the 165 hand-started runs came from the page and which from a chat (item 11); why the
  three tables Harness would choose a helper's model from are empty (item 7); the exact line that leaves the
  Copilot write pending (item 44); whether automatic sign-in is switched on at either test computer (item 9); why
  the running app's clock is on a different zone from the job's, and since 16 December from this Mac's (item 20);
  whether the 9 December answer about WhatsApp was given on the Plan Queue page or through a chat, and the chat in
  which the 18 December ruling on test accounts was given (item 42 quotes the live-check file); which of the two
  Discord bots is Harness's (item 42); whether a Claude reviewer finds the review skill that the queue's reviewer
  is told to apply, which Harness attaches for Codex only (item 3); what the Memory Browser's "Learned Patterns"
  panel holds today (item 8); how the inbox and reminder jobs write, and so why none of their runs carries the
  mark (item 17); who approved each of December's eleven archive batches (item 18); how much of each old chat the
  stored session text holds (item 35); which kinds of session are handed the privileged settings command (items 24
  and 25); whether Computer Use at Unrestricted does reach the window that asks the pull-request question, which
  was read in the code and not run, and whether anything outside Computer Use (a shell command that clicks, say)
  can (item 25).

## Suggested order

Finish December's open plans first where they touch the same code (plans 03, 04, 05, 06, 09 and 10). Plan 03's
Step 2 was rewritten on 19 December to keep the pause you chose on 18 December, and it now deletes nothing. The
pause itself is built on a branch by a job that is set aside, so it is not on main yet. Items 19 and 29 sit beside
that rule. Then:

1. **Quick fixes, one small plan:** items 13, 16, 44, 45 and 23; the stop time of item 20; the two counts of item
   37; and item 10, whose last part waits for item 2. Item 13's second part follows the independent check of the
   queue's detector.
2. **Seeing what finished:** items 31, 32, 33 and 35. Several later items report into item 31's morning view.
3. **Learning:** items 1, 2, 3, 7 and 8 (needs Decision 2).
4. **The queue runs itself:** items 11 and 12 (needs Decision 4), then 15 (needs Decision 7) and 14.
5. **Live checks:** the rest of item 20, then items 22 and 9.
6. **Cheaper failures:** items 19, 21 and 24.
7. **Measured self-improvement:** items 4 and 6, then 5 (needs Decision 3).
8. **Goals:** items 26 to 30 (needs Decision 1).
9. **Reach and upkeep:** items 34, 36, 38, 39, 40, 41, 25 and 17; item 37's clean-up, which is the first use
   of item 28; item 18 (Decision 6); item 42 (Decision 5); item 43.

## Sources

- Harness at commit `569075af9` (18 December 2026); line numbers are as at that commit, and a commit's date is the
  day git records for it (a few made just after midnight fall a day earlier in UTC; item 36 gives one of those in
  UTC, with its hour). Six later commits by 09:30 UTC on 19 December: `6c9c157ca` changed two register documents,
  `028773c95` added the pretend Cursor tool that item 22 names, and `f08c4ea37` lets a throwaway test worker pass
  for an older build; of the files this list cites it changes one, adding a row to the capability-repair runbook's
  table of test controls, below the lines item 22 cites. `de507a358` and `326ce8e30` closed December plans 11 and
  13 (documents only; item 1 cites plan 11 under its closed name), and `6ec3b6b2f` landed Step 1 of plan 10, a
  shared error note, in seven files this list does not cite. Harness's records under
  `~/Library/Application Support/harness` (`loop-mode/loop-mode.db`, `rlm/rlm.db`, `logs/app.log*`,
  `session-watcher/`, `settings.json` and the app's saved page-visit count) were read without changing them; from
  `settings.json` no secret value and no account name was read. Plans, specs and live-check files are working
  files that queue jobs keep editing: their line numbers are as read on 18 and 19 December and will drift.
- The projects beside it, as fetched on 18 December: opencode `e1ebea06d59`, t3code `0f8422e4f2`, codex
  `137c8858bf9`, hermes-agent `4c9722838bb`, openclaw `03c0a45c5d4`, storybloq `1852c65b`, oh-my-opencode-slim
  `a0f78dd64`, oh-my-codex `9120c92a`, agent-orchestrator `814b061b76a`, jean `d73e9663`, CodePilot `7817ec47`,
  pi `82ea4e1e0`, claw-code `fb1cd228`, claude-code `118e07a`, copilot-sdk, nanoclaw, OB1, mempalace-reference,
  rtk, tura, CodexDesktop-Rebuild and codex-plugin-cc.
- Your own older notes in the same folder (`online-orchestrator`, `subagents-plan.md`, `ai-orchestrator-plans`,
  `getideasprompt`) were read and hold nothing this list does not already cover. `discordapi` was not opened.
- Outside pages are named in the items' Evidence lines. The three behind "Considered and not proposed" are
  anthropic.com/engineering/components-of-agent-memory, arxiv.org/abs/2602.12670 (the skills benchmark) and
  arxiv.org/abs/2610.01471 (the study of two reviewers); the Hermes figure there is at hermes-agent
  `agent/oneshot_footprint.py:4-6`.
- The 21 research reports, the reviewers' reports and the comparison with your earlier plans are in
  `_scratch/newdec-audit/` (scratch, not kept in git).
- `docs/decisions/rejected/` and `claude_dec-todo.md` with its thirteen plans, read before anything was proposed.
  Your earlier decisions were looked for afterwards: your answers of 20 October
  (`docs/plans/2026-10-20-oct2-decisions-for-james_completed.md`), the decisions in both October lists, the
  November Plan Queue and reliability plans, October's phase plans and parked follow-ups, the home-base plan, the
  sign-in plan and the open plans and specs beside them. The items they touch say so in their Today and Near
  lines. How far that search reached is under "What was not checked".
