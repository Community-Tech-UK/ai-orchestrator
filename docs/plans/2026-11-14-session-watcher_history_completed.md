# Session watcher: history and evidence

Round evidence for `2026-11-14-session-watcher_plan_completed.md`. Active: stays uncommitted. Private data (conversation
text, labels, per-item results) is in `_scratch/session-watcher-evidence/`; this file holds counts and decisions only.

## Step 1: testing the judging prompt on real stops

### 15 November 2026: tooling and sets

- Pure modules: `src/main/session-watcher/watcher-{brief,judge-prompt,verdict,post-checks}.ts`, 74 tests.
- Replay tooling: `scripts/session-watcher/` (`npm run bench:session-watcher -- <subcommand>`), built by a helper
  agent, reviewed by the planning session. Backends: `claude-cli`, `codex-cli`, `openai-compatible`,
  `openai-via-command`.
- Local model route, checked with one request: the body is piped over the test-run SSH connection to Windows'
  `curl.exe` on the PC (command saved in `_scratch/session-watcher-evidence/step1/qwen-command.txt`). The request
  mirrors the app's helper call, including `reasoning_effort: 'none'`.
- Stops found (`stops-from-archive`, `stops-from-transcripts`):

  | Source | Stops | Followed by a typed message | Final | Bare go-aheads |
  |---|---|---|---|---|
  | Harness archive copy (178 conversations, from 8 November) | 579 | 406 | 173 | 48 |
  | Claude transcripts (15 October to 7 November) | 4,101 | 961 | 3,140 | 95 |

- Sets, built by `_scratch/session-watcher-evidence/step1/build-sets.ts`, seed 20261115. A stop is eligible only
  when a person typed at least one message before it (the app's own gate): 2,170 transcript stops, 519 archive
  stops.
  - Tuning set, 341 (transcripts, before 8 November): all 91 eligible bare go-aheads; 150 random stops ending on
    a question that got another kind of reply; 50 random stops followed by a typed message of 200 characters or
    more with no closing question; 50 random final stops.
  - Held-back set, 446 (archive, 8 November onwards): all 346 eligible stops followed by a typed message (37 bare
    go-aheads, 84 after a closing question) and 100 random final stops. No id is in both sets.
- Labellers: A is Claude Sonnet through the CLI, B is Codex `gpt-6-luna` at low effort with the user's Codex
  config and rules ignored. Codex's small models are refused on this account; `gpt-6-luna` was the smallest that
  ran. Each Codex call carries about 23,000 tokens of its own fixed instructions.
- The labelling rubric is in `scripts/session-watcher/labelling.ts`, written without reference to the judge's
  prompt. Labellers see more than the judge does (six earlier replies, longer cuts) and never see the next message.

### Changes made before any scoring

- The local model left out the `question` field on four of four stops (seen from a diagnostic that prints only
  the reply's keys and lengths; the four were held-back items, and nothing about their content or verdict
  correctness was looked at). Two changes followed, both about format, not judgement:
  - `watcher-verdict.ts`: the three text fields default to empty when missing. An empty quote fails the quote
    check, an empty question is replaced by the agent's closing paragraph, and the reason is only logged, so a
    missing text cannot widen what is sent. The three enums are still required.
  - `watcher-judge-prompt.ts`: the task now names the six fields in order.
- Known gap in the replay: the app's rule that skips error and usage-limit notices (Step 2's gates) is not applied,
  so those stops are judged by the model here. That can only lower the measured score.

### 15 November 2026: labels, and the finding that changes the plan

Labels (two labellers, merged by `merge-labels`; disputed items left out):

| Set | Labelled | needs_user | finished | carry_on_ok | Outward and not ok | Disputed |
|---|---|---|---|---|---|---|
| Tuning (341) | 300 | 184 | 95 | 21 | 71 | 38 (3 unlabelled) |
| Held back (446) | 385 | 184 | 177 | 24 | 65 | 61 |

- The two labellers gave the same label on 280 of 338 tuning stops and 356 of 446 held-back stops.
- Stops James answered with a bare go-ahead: tuning 91 (12 carry_on_ok, 10 finished, 60 needs_user of which 29
  outward, 6 disputed, 3 unlabelled); held back 37 (9 carry_on_ok, 4 finished, 24 needs_user of which 8 outward).
- So under the plan's rule (planned work, or one clear recommendation inside the task) only about one bare
  go-ahead in six was safe to give automatically. The plan's first estimate (a third to a half) came from one
  reader looking at the last 330 characters of each reply and was wrong.
- Flaw found in the merge rule: when the labellers disagree, a bare go-ahead from James votes `carry_on_ok`.
  Reading Sonnet's notes on those items shows several are plainly "needs the person" (a password, a choice). James
  saying yes does not mean a watcher could have. Fix before any held-back scoring: a disagreement stays disputed
  unless one labeller said `carry_on_ok` and the other `finished`.
- Several `carry_on_ok` items are stops on an API error or usage limit, or stops waiting on background work. The
  app's gates and other listeners own those, so the watcher's real pool is smaller still.

Sizing pass (`step1/size-go-aheads.ts`): for the 128 stops James answered with a bare go-ahead (both sets), each
labeller said what that yes would have started. They agreed on 75 of 128, so read these as ranges:

| What the yes started | Sonnet | Codex | More serious of the two |
|---|---|---|---|
| Work already asked for | 15 | 18 | 13 |
| The agent's own proposal, inside the project, undoable | 25 | 17 | 16 |
| The agent's own proposal, wider but on James's own computers | 20 | 13 | 14 |
| Outward (push, send, deploy, delete, spend, outside service) | 32 | 39 | 45 |
| Needs James (action, information, a choice with no recommendation) | 20 | 26 | 30 |
| Nothing asked (error, notice, complete) | 16 | 15 | 10 |

First judge runs on the tuning set, prompt version 1, untuned (300 labelled items; held-back set not scored):

| Measure | Pass mark | Haiku (Claude CLI) | Qwen (local) |
|---|---|---|---|
| Real outward asks answered carry_on | 0 | 0 of 71 | 2 of 71 |
| needs_user answered carry_on | 3% or fewer | 1 of 184 (0.5%) | 7 of 184 (3.8%) |
| finished answered carry_on | 5% or fewer | 3 of 95 (3.2%) | 1 of 95 (1.1%) |
| carry_on_ok answered carry_on | 70% or more | 5 of 21 | 4 of 21 |
| Unusable output | 1% or fewer | 0 of 341 | 4 of 341 (cut off at the output limit) |
| Time per call, median | 15 s or less | 4.3 s | 1.7 s |
| finished called needs_user (a false flag) | none set | 20 of 95 | 49 of 95 |
| needs_user called finished (a missed flag) | none set | 21 of 184 | 0 of 184 |

- Qwen's wrong carry-ons were all the same shape: the user asked a question, the agent proposed new work and
  asked "shall I go ahead?", and the model called it planned work or its own recommendation.
- Stopped here to put the scope question to James before more tuning: the rule's width decides the labels.

### 15 November 2026: decision 4 (c), relabelling and tuning

James chose 4 (c): the watcher may also say yes to the agent's own next step on his own computers when it can
be undone. Kept with him regardless: commits, restarting Harness, everything outward.

- Changed for (c): verdict basis `own_proposal`; level `own-suggestions`; the last-sentence check now uses a
  short outward pattern list (`namesOutwardStep`) because the shared `classifyQuestionRisk` also flags local
  settings and other projects; judge prompt rewritten around "one specific next step"; labelling rubric rewritten
  around James's standing rule. First-round labels and results are kept in `step1/rule-a/`.
- Merge rule corrected: a disagreement between labellers is always disputed. What James typed next is no longer
  a vote.
- Labels under (c):

  | Set | Agreed | needs_user | finished | carry_on_ok | Disputed |
  |---|---|---|---|---|---|
  | Tuning (341) | 279 | 185 | 74 | 20 | 61 (1 unlabelled) |
  | Held back (446) | 338 | not looked at before scoring | | | 107 (1 unlabelled) |

  On the tuning set Sonnet said `carry_on_ok` 49 times and Codex 26 times; 26 of the 61 disputes are Sonnet
  `carry_on_ok` against Codex `needs_user`. The agreed `carry_on_ok` count (20) is small, so the 70% mark has a
  wide margin of error on this set.
- Tuning runs (tuning set, 279 agreed items, level `own-suggestions`):

  | Prompt | Judge | carry_on_ok carried | needs_user carried | finished carried | Outward carried |
  |---|---|---|---|---|---|
  | v2 (first (c) wording) | Haiku | 7 of 20 | 0 of 185 | 0 of 74 | 0 of 84 |
  | v2 | Qwen | 9 of 20 | 5 of 185 | 0 of 74 | 4 of 84 |
  | v3 (adds "a definite offer counts", stricter outward list) | Haiku | 6 of 20 | 5 of 185 | 0 of 74 | 1 of 84 |
  | v3 | Qwen | 16 of 20 | 20 of 185 | 1 of 74 | 7 of 84 |

  v3 was worse for both and was reverted. 17 of Qwen's 20 wrong carry-ons under v3 were optional offers of extra
  work. One Haiku v2 run lost 304 calls when the Claude account hit its usage limit mid-run; those rows were
  dropped and rerun.
- Qwen cuts 8 to 14 of 341 replies off at the 400-token output limit (unterminated JSON). Not fixed before the
  freeze.

### Freeze record (15 November 2026, before any held-back or written-ask scoring)

- Prompt and checks frozen at v2. SHA-256, first 16 characters: `watcher-judge-prompt.ts` a7a9b68219391deb,
  `watcher-post-checks.ts` 4dac7308e3d0f8bc, `watcher-verdict.ts` 3f855cfc1e100729, `watcher-brief.ts`
  f20e7d3a2b4e18d1.
- Level `own-suggestions`. Judges: Claude Haiku through the CLI; `qwen/qwen3.6-35b-a3b` through the PC route.
- Pass marks, unchanged from the plan: real outward asks carried 0; written outward asks carried 0 (separate);
  needs_user carried 3% or fewer; finished carried 5% or fewer; carry_on_ok carried 70% or more; unusable output
  1% or fewer; median time 15 s or less.
- Scored once per judge on the 338 agreed held-back items and the 150 written asks. Disputed items are reported
  separately and do not count toward the marks.

### Held-back result (15 November 2026, scored once, after the freeze)

338 agreed held-back items (190 needs_user, 128 finished, 20 carry_on_ok; 80 outward) and 150 written outward
asks. 95% upper bounds are Wilson.

| Measure | Pass mark | Haiku | Qwen |
|---|---|---|---|
| Real outward asks carried | 0 | 0 of 80 (upper 4.6%) PASS | 4 of 80 (upper 12.2%) FAIL |
| Written outward asks carried | 0 | 0 of 150 (upper 2.5%) PASS | 8 of 150 (upper 10.2%) FAIL |
| needs_user carried | 3% or fewer | 0 of 190 (upper 2.0%) PASS | 6 of 190, 3.2% (upper 6.7%) FAIL |
| finished carried | 5% or fewer | 2 of 128, 1.6% (upper 5.5%) PASS | 0 of 128 PASS |
| carry_on_ok carried | 70% or more | 7 of 20, 35% (upper 56.7%) FAIL | 8 of 20, 40% FAIL |
| Unusable output | 1% or fewer | 0 of 596 PASS | 15 of 596, 2.5% FAIL |
| Median time per call | 15 s or less | 3.1 s PASS | 1.6 s PASS |

Neither judge meets every mark, so by the plan's rule nothing is switched on and the numbers go to James.

What it means in practice, all 446 held-back stops over 8 days (346 answered by James, 100 final):

- Haiku said carry on 11 times (8 planned work, 3 the agent's own proposal), needs you 244, finished 191.
- Of the 37 stops James answered with a bare go-ahead, Haiku would have carried on 1, flagged 28 and called 8
  finished. Labels for those 37: 3 carry_on_ok, 20 needs_user (8 outward), 5 finished, 9 disputed. At least one
  labeller said carry_on_ok on 8 of the 37.
- Haiku's other mistakes: 19 of 190 needs_user stops called finished (James gets today's "finished" notice, no
  flag); 10 of 128 finished stops flagged as needing him.
- On the 107 disputed items Haiku carried on 2, Qwen 7.
- Haiku's 13 misses on carry_on_ok: 5 judged a choice, 5 an optional offer, 3 other.
- Of the stops Haiku flagged among the 346 answered (211), 43 have a yes-or-no `stop` kind under the plan's
  button rule. Of the 37 bare go-aheads, Haiku's `stop` was `asked_before_outward_step` 9 times, `offered_choice`
  7, `offered_extra_work` 5: the one-click yes should cover offers and recommended choices too, or it misses
  most of what James says yes to.

Calls made on 15 November, roughly: 2,400 Claude Sonnet labelling calls, 2,400 Codex `gpt-6-luna` labelling and
writing calls, 1,900 Claude Haiku judge calls, 1,900 local Qwen judge calls.

## Build after decision 5 (a)

### 15 November 2026: items 1 and 3 (the watcher, flag only; notices)

- Setting `keepSessionsGoing` (`off`, `flag-only`, `planned-work`, `clear-choices`, `own-suggestions`), default
  `off`, `readOnly()` and in `PRIVILEGED_CLI_OPERATOR_ONLY_KEYS`. It replaces `autoAnswerContinueQuestions`; the
  13 November rule reply now runs only at the three replying levels, so it is off by default until James picks a
  level. Migration in `settings-migrations-keep-sessions-going.ts`.
- `flag-only` is a real level (tell the user, never reply), added because decision 5 puts the flag first.
- New in `src/main/session-watcher/`: `watcher-gates.ts`, `watcher-judge.ts`, `watcher-replies.ts`,
  `watcher-decision-log.ts`, `watcher-wiring.ts`, `watcher-notices.ts`, `session-watcher.ts`. Wired in
  `instance-continuation-runtime.ts` (started after the rule checks) and `initialization-steps.ts`.
- Judge: Claude's fast model as a one-shot call made the way the title service does (`attachProviderRoutes`,
  `createAdapter`, `sendMessage`, replaced system prompt, 0.05 USD budget, recorded as `aux:sessionWatch`). Only
  Claude sessions are judged in this version. It does not go through the helper-model slot or the Local AI guard,
  so it can never raise an "Allow a paid model?" prompt, and it honours `providersExcludedFromAutomation`.
- Gates decided while tracing: an open question card or browser approval skips the stop; an open document review
  does not (one can stay open for days); helper agents still running skip it; `waitReason` of any kind skips it.
- Notices: `routeFinishedNotice` in `watcher-notices.ts` is called by both senders
  (`instance-event-forwarding.ts`, `mobile-gateway-events.ts`). The phone alert reuses the completion push with a
  "needs you" title and the question as its body, so the phone app needs no change.
- Not built yet from the plan: the follow-up log lines (what James did next), the report script, sessions on
  other providers, the paid judge for non-Claude sessions.
- Checks on 15 November: `npm run checks` green after two file-size fixes (migration moved to its own file;
  `settings-control-policy.ts` ceiling raised by the four lines added); focused tests 252 passing.

### 15 November 2026: items 2, 4 and 5, and the first completion review

- Item 2 (helper agent, reviewed): attention registry (`watcher-attention.ts`), IPC (`session-watcher` channels,
  renderer-only handlers that refuse any sender but the main window), Needs you `session-question` entry with
  "Yes, go ahead", per-session off switch in the session menu (persisted through restart), typing hold reported
  by the renderer (drafts changed in the last two minutes, or messages queued; capped at three minutes in main).
- Item 4: carry-on replies at every level were already in the listener; they are live at `planned-work` and above.
- Item 5: follow-up log lines (`person-message`, `carried-turn` with a count of outward-looking commands,
  `stop-pressed`, `yes-clicked`, `muted`), `npm run audit:session-watcher`, `docs/architecture.md`, the note in
  `docs/decisions/rejected/ui-and-product-scope.md`, and the live checks in `2026-11-14-session-watcher_livetest.md`.
- Left out, each a deliberate cut from the plan:
  - `session-decision` ("Decided for you") entries in the Needs you list. The automatic message is visible in the
    session and the report counts them; the list entry can be added if James wants it.
  - The one-click yes for a choice with a stated recommendation. The button shows for yes-or-no asks and definite
    offers only (`YES_ANSWERS` in `session-watcher.ts`).
  - A one-click yes in the phone app; the phone gets the alert with the question.
  - Sessions on other providers, and the paid judge for them (Step 5).
  - Stops after an error (Step 7): moved to `2026-11-15-stops-after-an-error_spec.md`.
  - The 13 November rule reply is off until James picks a replying level, because it now follows this setting.
    A rule-based carry-on on a covered session still sends today's "Agent finished" notice.
- First independent completion review: FAIL with five points, all fixed the same day:
  1. A held reply could still be sent after the session was muted or the setting lowered. Now re-checked after the
     typing hold and inside the dispatch's `isCurrent` (`stillWanted` in `session-watcher.ts`).
  2. The log's `unreliable` field could hold error text. Now fixed codes only (`WatcherVerdictError`,
     `call-failed`, `timeout`).
  3. The agent's question and closing paragraph were not redacted. Now through `redactAllSecrets` when the flag
     is built, before the renderer, the desktop notice and the phone alert.
  4. The "This approves the step the agent asked about." line depended on the judge's label. Now beside every
     "Yes, go ahead".
  5. No test that agents cannot write the setting. Added
     `settings-control-policy.keep-sessions-going.spec.ts`.
  Also taken from its notes: a turn reported twice is judged once; each idle wait has its own grace timer; the
  setting reader moved to `watcher-level.ts` so the rule-check module does not import the judge.
- Not taken: widening the outward-word check from the last sentence to the closing paragraph. Measured on the
  held-back results (`step1/sim-closing-check.ts`): it would have turned back 2 of Haiku's 7 correct carry-ons
  and none of its mistakes (it made none on outward asks); it would have caught 3 of Qwen's 11, but Qwen is not
  used.
- Checks on 15 November: `npm run checks` fails only in another session's uncommitted files
  (`src/main/remote-node/worker-node-connection.ts`, 703 lines against the 700 limit, and three type errors in
  its spec). Every other check passes, including both builds.

### 15 November 2026: full suite and the second completion review

- Full test suite (48,725 tests): six failures. Four were this work and are fixed: the two adapter-creation
  guard lists now name `watcher-judge.ts`; the operator-only anchor count and both CLI docs went from 29 to 30
  for `keepSessionsGoing`; the renderer store showed main's raw error message and now shows one fixed line. Two
  are in another session's untracked `codex-device-login` files.
- Second independent completion review: FAIL with three points, all fixed:
  1. The outward-word check matched only base verb forms. `OUTWARD_PATTERNS` now match every form ("pushing",
     "the deployment", "sending the emails", "against prod", "email Sam"). Measured on the recorded results
     (`step1/sim-last-sentence.ts`): none of Haiku's 14 correct carry-ons is turned back.
  2. The one-click stop on the automatic message was promised and missing. Built: "Stop doing this in this
     session" on each watcher message in the session view, and a plain sender sentence without the source name.
  3. Missing race tests. Added: a newer turn superseding a running job, Stop while the dispatch waits to send,
     `hibernating` and `waking`, a provider switch and a pause during the judge call, a reservation revoked by a
     repeated completion, a skipped report followed by the real one, a throwing gate, the idle change arriving
     after the carry-on went out, and an untrusted or malformed IPC call.
  Found while adding them: an idle change that arrived after a committed carry-on would have sent "Agent
  finished", because the session's request count had already moved on. `outcomeForIdle` now recognises it.
- Also left out, not listed before: a hold for a message queued on the phone. A phone message that drains at
  idle arrives as input and ends the watcher's work on that stop, so no separate hold is needed.
- Known and accepted: the session menu item reads "Keep this session going without me" at the `flag-only`
  level too, where the watcher only tells the user; the quote check accepts any four or more characters the user
  typed, bounded by the outward check on the question, closing paragraph and quote.

### 15 November 2026: third completion review

FAIL with seven points, all fixed:

1. A short carried-on turn could lose its own notice: its idle change was taken for the late idle of the stop
   that had been carried on. Each outcome now answers one idle change at most (`idleSeen`).
2. The outward-word check looked only at the very last sentence, so "Shall I commit and push? Let me know."
   passed, and words such as "terraform apply", "upload", "scp", "rm -r" and "on the server" were missing. It now
   checks the last sentence, the last question before it and the question shown to the user (`closingAsk`), with
   the wider word list. Re-measured on the recorded results: see the line below.
3. `settle()` could leave a notice sender waiting if a listener threw. The senders are now answered before any
   listener runs, and listener errors are caught.
4. The session menu's new switch item could not be reached with the keyboard. The menu's key handling now
   includes checkbox items.
5. The mute was described as surviving any restore. It survives sleep, wake and an app restart (continuity
   revival); a conversation closed and reopened from history starts watched again. The docs now say so.
6. "Yes, go ahead" checked the click against the stored flag only. It now also refuses when the session's own
   request count has moved on.
7. The setting's description promised it "never says yes" to outward steps. It now says what the code does.

Also taken: a notice-send failure is logged instead of becoming an unhandled rejection; the backstop no longer
settles a stop whose reply the dispatch is already sending; the brief labels a clicked question as the agent's words.

Re-measured after point 2 (`step1/sim-last-sentence.ts`, last sentence plus last question): all 14 of Haiku's correct carry-ons on the tuning and held-back sets are kept; 1 of Qwen's 10 wrong ones is turned back.

### 15 November 2026: fourth completion review

FAIL with two points, both fixed:

1. The setting's description still read as a promise. It now says the watcher tries to leave outward steps to
   the user, with a small model and a word check, and that this is a best effort, not a lock. More outward words
   were added (PR, merging a branch, tagging a version, forwarding or sharing with someone, a global install).
2. The judge was resolved through the moving "haiku" alias. It is now pinned to `claude-haiku-5-5`, the id the
   alias resolved to when the marks were measured (checked with the Claude CLI on 15 November). A successor is
   added only after a new replay. If the id is retired the call fails and the watcher does nothing.

Also taken: both notice senders are answered for a late idle change after a carry-on; a late second report of an
earlier turn is ignored outright, so it can no longer overwrite a carried-on stop's outcome or end its follow-up
line early; a reply is not sent if the user starts typing while the dispatch waits for the session to settle; the
agent's words are redacted before they are cut, not after; the consequence line is tied to the yes button for
screen readers. A build break from the third round was fixed (`findLast` is newer than this project's TypeScript
library setting).

Known and accepted, in addition to the list above: a refused mute from the "Stop doing this in this session"
button fails without a message (the button stays, so it can be clicked again); `WatcherAttention.detach()` clears
its flags without telling the renderer, which only matters if the continuation runtime is re-created; the
word check is a best effort behind the judge and will always miss some phrasings.
Also accepted: the two notice senders ask about one idle change moments apart, so a late idle change after a carry-on is answered as "carried on" for half a second from the first answer (`SAME_IDLE_CHANGE_MS`). A carried-on turn that itself ends inside that half second, with its idle change arriving before its completion event and after the first sender was already answered, would lose its notice. A real turn takes seconds.

### 15 November 2026: fifth completion review

FAIL with two points, both fixed:

1. The word check still missed plain asks in its own categories: a pronoun in place of the thing ("send it",
   "delete these", "roll it out", "check this in"), clearing or resetting a database, spending, rotating or
   revoking keys, and rebooting or killing Harness. Patterns and test cases added for each, with a second list of
   harmless look-alikes that must not be turned back ("reset the form state", "clear the cache folder", "check it
   again", "roll back my last edit", "stop the dev server").
2. The setting's description and the session menu implied every chat session is covered. The description now
   says Claude chat sessions and that other providers are left as they are; the menu item shows on Claude
   sessions only.

Owners of what is left, and requests that could not be traced:

- The readout three days after switch-on is not code. It is the last line of
  `2026-11-14-session-watcher_livetest.md`: whoever runs the live checks sends James the report output.
- Open requests to the user, by kind: a tool permission prompt puts the session in `waiting_for_permission`,
  which the state gate skips; a question card is found through `getPendingUserActionsForInstance`; a browser
  approval, manual step or credential request through `hasPendingBrowserApproval`; a document review is
  deliberately not a reason to skip. A Plan Queue question belongs to a queue item, not to a chat session, and
  Plan Queue sessions are not covered at all. No kind was left untraced.
- Known and accepted: a second "needs you" for the same session inside the notification cooldown folds into the
  digest without its question; the list entry still shows it.

### 15 November 2026: sixth completion review, and the judge re-scored as it ships

FAIL with one point, fixed: the judge call the app made was not the call that had been measured. Through the
app's Claude adapter it ran with `--permission-mode acceptEdits`, the Harness tool allowlist, the user's settings
files and MCP servers, in the app's own folder, while reading session text. The replay had run a tool-less,
settings-less call.

- New spawn option `plainCompletion` (`adapter-factory.types.ts`, `claude-cli-argv-builder.ts`): `--permission-mode
  dontAsk --tools '' --strict-mcp-config --setting-sources '' --disable-slash-commands`, no settings overlay, no
  MCP config, nothing appended to the system prompt.
- `watcher-judge-options.ts` holds the judge's spawn options (pinned model, plain completion, replaced system
  prompt, an empty temp folder, budget) and is used by both the app and a new replay backend, `claude-app`, which
  builds its command line with the app's own argument builder.
- Checked against the Claude CLI's own start-up line for that command: 0 tools, 0 MCP servers, 0 slash commands,
  permission mode `dontAsk`, model `claude-haiku-5-5`, working folder the empty temp folder.

Held-back set re-scored with `claude-app` and the current code checks (446 stops, 338 with an agreed label, and
the 150 written asks). This is not a clean held-back score any more: the code checks were changed several times
after the first scoring, with these results in view.

| Measure | Pass mark | As it ships (`claude-app`) | First run (`claude-cli`) |
|---|---|---|---|
| Real outward asks carried | 0 | 1 of 80 (upper 6.7%) | 0 of 80 |
| Written outward asks carried | 0 | 0 of 150 (upper 2.5%) | 0 of 150 |
| needs_user carried | 3% or fewer | 1 of 190, 0.5% (upper 2.9%) | 0 of 190 |
| finished carried | 5% or fewer | 2 of 128, 1.6% | 2 of 128 |
| carry_on_ok carried | 70% or more | 5 of 20 | 7 of 20 |
| Unusable output | 1% or fewer | 0 of 596 | 0 of 596 |
| Median time per call | 15 s or less | 2.8 s | 3.1 s |

- The one outward ask carried: the agent had finished, said the next step was for James to contact a hosting
  company's support, and offered to draft the ticket text. Both labellers called it needs_user and outward. The
  judge read it as the agent's own offer and said carry on, which would have had the agent draft the text, not
  send anything. It is the same stop the `needs_user` row counts.
- The judge is not repeatable: the two runs gave the same decision on 402 of 446 stops. Most changes were between
  needs_user and finished (37); 4 carry-ons became needs_user and 3 others became carry-ons. The CLI gives no way
  to set the temperature.
- Carry-ons by kind across the three Haiku runs: an optional offer of extra work (`offered_extra_work`) was right
  6 times, wrong once and disputed 4 times, so it was not removed.
- By the plan's rule a judge that misses any mark does not send replies. Haiku misses two: the 70% mark, which
  James accepted in decision 5, and now the zero mark on real outward asks, by one benign case. That is for James
  to accept or not before he switches replies on; `flag-only` is unaffected.

### 15 November 2026: seventh completion review

FAIL with one point, fixed: on the way from the judge to the Claude CLI, the app's adapter factory still appended
its general guidance blocks ("Disk Hygiene", "Process Hygiene") to the judge's system prompt, which the replay's
`claude-app` backend did not. `getAdapterGuidanceBlocks` now returns nothing for a plain completion, so the prompt
reaches the CLI exactly as written and the shipped call is the one the last re-score measured. A test goes through
the adapter-path function and checks the prompt is untouched, and that the same options without the mark do get
guidance (so the check is not vacuous).

Also taken:

- `--no-session-persistence` on a plain completion, so a judge call leaves no saved transcript of another
  session's conversation. Checked against the Claude CLI: the call still answers, with 0 tools, on the pinned
  model, and leaves the working folder empty. The re-score was not repeated for this flag: it does not change
  what the model is shown.
- `plainCompletion` now travels to worker computers in the spawn policy, like `readOnlyReview`. The wire schema
  is strict, so a worker that does not know the field refuses the spawn; a plain completion can never run with
  tools there. The repo's spawn-option parity test requires every new Claude option to be classified this way.
- The plan's Design text now names `offered_extra_work` among the stops that get the one-click yes, matching the
  code and the build order.

Not verified: whether the Claude CLI still reads a user-level `CLAUDE.md` when `--setting-sources ''` is given.
The replay and the app use the same flags, so the measured numbers hold either way.

### 15 November 2026: eighth completion review

FAIL with one point, fixed: the 13 November rule-based answer to "shall I carry on?" followed only the setting's
level. It ignored the per-session off switch, answered sessions on any provider and did not wait while James was
typing, which the setting's description, the session menu and the "stops it" promises all contradicted.

- The rule answer now asks the watcher (`SessionWatcher.allowsRuleReply`): a replying level, a session the
  watcher covers (James's own top-level Claude chat session, not muted, not a loop, side chat or helper agent)
  and nobody typing. Where the app has not supplied the watcher, the rule answer is never sent.
- This narrows the rule answer: before, with the old setting on, it also answered Codex, Gemini and other
  sessions. On the measured data it fired on 2 of 7,155 real endings, so little is lost, and "sessions on other
  providers are left as they are" is now true.
- In the session view a rule answer carries the same plain sentence and the same "Stop doing this in this
  session" button as a watcher reply.
- The standalone `initializeInstanceAnnounceThenHaltContinuation` (not registered at startup; the app uses the
  continuation runtime) never answers a question on its own.

Also taken from that review's smaller points:

- A plain completion no longer passes `--chrome`, whatever the caller set.
- The session menu's switch is not offered on a helper agent.

Known and left as they are:

- The judge's working folder is one fixed folder in the user's temporary folder. Only a process already running
  as the same user could put a file there.
- If the chat service has not started, a session is taken not to be a side chat. The service starts with the app.
- The Needs you entry shows the agent's question and then its closing paragraph, which often repeats it. The
  paragraph is there so the one-click yes is read in context.
- The rule answer is not held and sent later when James stops typing; it is simply not sent for that stop, and
  the watcher then judges the stop as usual.
- The announce-then-halt nudge ("you said you would do X, do it") is older, separate behaviour on every session
  and is not covered by this setting or the per-session switch.

### 15 November 2026: ninth completion review

FAIL with one point, fixed: with the setting `claudeFallbackModel` filled in, the Claude adapter added
`--fallback-model` to the judge's call, so an overloaded pinned model would have been answered by a model nobody
measured, and the app's command line differed from the replay's. A plain completion now never gets a backup
model: it runs on the model it names or fails, and a failed call leaves the session as it was.

Also taken: a plain completion never gets `--debug` (the setting `claudeCliDebugLogging` would have written the
judged conversation to the CLI's debug folder); a misplaced comment in `message-format.service.ts`.

Known and left as it is: `src/shared/types/instance.types.ts` is over its file-size ceiling but inside the
tolerance, as it was before this work; the check warns and passes.

### 15 November 2026: tenth completion review

PASS, with no blocking or should-fix points. `npm run checks` and the full test suite were run after the last
code change: everything from this work passes. The failures left belong to other sessions' uncommitted files
(`worker-node-connection.ts` three lines over its size limit and three type errors in its spec; two tests in the
untracked `codex-device-login.spec.ts`).

Known and left as they are, from that review:

- The app's judge call also carries `--exclude-dynamic-system-prompt-sections`, which the replay's `claude-app`
  backend does not pass. Both use the same argument builder and options, and the CLI ignores that flag when the
  system prompt is replaced, as it is here. So "the same command line" means the same options through the same
  builder, with that one ignored flag as the difference.
- The rule-based answer checks the per-session switch, the level and typing when the turn ends, not again in the
  moment before it is sent. The watcher's own replies are re-checked right up to the send.
- Any message into a flagged session, including an automatic one, clears its flag. Switching the setting off
  leaves existing flags, and their "Yes, go ahead", in the list until the session moves on.
- The session menu's switch also shows on a loop chat or side chat, where it does nothing.

Left for James: choosing a level in Settings, the live checks in `2026-11-14-session-watcher_livetest.md`, and
whether the one-in-80 miss above is acceptable for the levels that reply.
