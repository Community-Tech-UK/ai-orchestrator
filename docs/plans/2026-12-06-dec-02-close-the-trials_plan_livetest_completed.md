# Close the helper-agent and skills-list trials (December plan 02), live checks

> **Found a defect while running these checks?** Record it in
> `docs/plans/livetest-remediation-register.md` as a new `LT-NNN` item (index row plus observed
> behaviour, root cause, required behaviour, and acceptance). Run `node scripts/next-lt-id.mjs --reserve`
> first to get the number. Per-check evidence stays in this file.
>
> Before continuing, read `docs/plans/livetest-campaign-runbook.md`.

Plan: [2026-12-06-dec-02-close-the-trials_plan_completed.md](2026-12-06-dec-02-close-the-trials_plan_completed.md)

LC1 to LC7 and LC9 need no test copy of Harness: do not start dev-app.js. Each runs commands from the checkout that read Harness's own data on this Mac read-only and write only the four settings named in the plan. LC9 instead edits one untracked October live-check file in the root checkout on this Mac; if only its `_completed` name exists, tick LC9's box with `file closed, nothing to strike`; if neither name exists, leave LC9's box open with no mark. James asked for those four to be written (the December list's Decision 5 (a), answered 6 December 2026), so no check here waits for him and none is marked "Needs you" for saying "this Mac" or for writing one of those settings.

A check whose date has not come is left exactly as it is: its box open, with no "> Passed", "> Failed" or "> Needs you" line under it, and one sentence in the job's summary saying it is not yet due. A night on which nothing in this file could run may make the nightly run leave the file out for up to seven days, so a dated check can run up to a week late. That is expected.

Where the presence check fails (the job is on another computer, or the data folder cannot be read) or $AIO_MCP is missing, leave the box open with no mark and say so in the summary. Do not use the Settings page and do not look for the data elsewhere.

Results, the dates later checks need and every "For James:" line are written under the check's own box in this file, never in the plan.

## What the plan settled (copied from the plan's Status; later checks read these, not the plan)

- Claude helper model set to `parent` on 8 December 2026. No "wording due" date: the value is not `sonnet`, so LC1, LC2 and LC3 do not apply.
- Codex helper agents in work Harness starts set to `off` on 9 December 2026.
- Codex helper agents in your chats set to `economy` on 9 December 2026 (the written rule's answer; it was not `economy-in-14-days`, so there is no "chats due" date and LC4 and LC5 do not apply).
- Codex checker skills list set to `full` on 9 December 2026; the trial is closed and its code removed. LC6 does not apply.
- LC7 does not apply: both Codex findings were written in the plan's history file on 9 December 2026.
  - Nudge finding (9 December 2026): by design; 6 of 6 chat rounds over 150M in 15 to 18 November had the wrap-up delivered, none stopped; the list's 22 did not reproduce.
  - Review-failure finding (9 December 2026): 463 of 2,337 dispatches have no result row (145 of 1,319 since 14 November, not 262 of 1,320); the counted cause is the Cursor reviewer reaching its 120 s deadline (230 against 31 finished), registered as LT-1270; 192 dispatches never ran a reviewer (178 on 9 and 12 November) and their cause is not recoverable because the log starts on 3 December.
- LC9 does not apply: Step 1 struck October's four trial boxes on 8 December 2026.

"For James:" lines (kept word for word from the plan):

- For James: Claude helper agents now start on the session's own model (8 December 2026). Helper spend per session could not be worked out. Could not be measured: helper re-spawn lifecycles (840) and helper outcomes (545).
- For James: Codex helper agents are now off in work Harness starts (9 December 2026). Queue jobs that landed: 83% without helpers, 79% with. Could not be measured: 14 queue jobs whose cost could not be worked out.
- For James: your Codex chats now use Cheaper helper agents (9 December 2026): too few chats to compare: 1 and 1 chats with three turns or more, where 40 a side were needed. Could not be measured: 16 chats with no usage readings.
- For James: Codex checkers now always see the skills list (9 December 2026); that trial had no measure and is closed.
- For James: Codex chats told to wrap up at 150 million tokens carry on by design (9 December 2026): 6 of 6 were told. The Cursor reviewer hit its 2-minute limit 230 times and finished 31 (filed as LT-1270). Could not be measured: why 192 reviews, 178 of them on 9 and 12 November, never started a reviewer (logs before 3 December are gone).

## Checks

LC8 was the only check this file had to run, and it passed on 21 December 2026. The other checks the plan describes (LC1 to LC7, LC9) were not needed, for the reasons above.

- [x] **LC8 (needs a real Codex sign-in; the settings above are already written; the app must be rebuilt from main first).**
  Why not in a job: it needs a signed-in Codex, which a job does not have.
  1. Rebuild: `npm run build:main && npm run build:renderer` from the checkout on main.
  2. Start a development copy with Codex installed:
     `node "$(git rev-parse --path-format=absolute --git-common-dir)/../scripts/remote-checks/dev-app.js" start --port <p> --data /tmp/aio-lt-dec02 --needs codex`
     (exit 3 means no computer has Codex: report a setup gap, do not use this Mac).
  3. In that copy start one Codex chat with `codexHelperAgentsChats` at `full` (`$AIO_MCP settings set codexHelperAgentsChats '"full"'` against the copy only) and one at `economy` (the default). Send one short message in each.
  4. Read the session-policy rows for each chat (the copy's `session-policy` folder under `/tmp/aio-lt-dec02`). Expected: each row's config keys include the helper-agent hint key. The rows keep key names only, so also record the hint text in the `config` of each chat's `thread/start` request. Expected (the plan's Step 6): the clean-start sentence (`Pass fork_turns="none" …`) at both `full` and `economy`; the start rule (`Start helpers only when asked …`) at `economy` only.
     (Wording corrected on 21 December 2026: it first said the second sentence appears at `full` only, which is the reverse of Step 6.)
  5. Start one Plan Queue checker on Codex in the copy and read its session-policy row. Expected: it shows the skills list shown (`codexCheckerSkillCatalog` is `full`; there is no checker arm).
  6. Stop the copy:
     `node "$(git rev-parse --path-format=absolute --git-common-dir)/../scripts/remote-checks/dev-app.js" stop --port <p>`
     (the same `<p>` as in step 2). Write the result and date under this box.
  Expected result: the hint key in both chats' rows; the clean-start sentence in both chats' requests and the start rule in the `economy` request only; and the checker row showing the skills list.

> Passed (2026-12-21): keys and checker row in "Evidence run — 2026-12-21"; hint text in "Evidence run — 2026-12-21, request text".

## Evidence run — 2026-12-21

Copy: `dev-app.js start --port 9652 --data /tmp/aio-lt-queue-ad80418f --needs codex`, started from the queue worktree on branch `queue/2026-12-06-dec-02-close-the-tr-80418f` (cut from main, which holds the plan's code). It ran on the test Mac (`ct-test-mac`), not this Mac. Codex there is signed in with James's personal OpenAI account (`james@shutupandshave.com`, ChatGPT sign-in; only the email claim was read, no token), not the disabled Community Tech account. The copy's startup check called Codex "degraded: installed twice (0.179.0 active, a stale 0.178.0 under `~/remote-checks`)", but chats and the checker started and answered normally. Driven over CDP with focus emulation on. The copy's `codexHelperAgentsChats` started at `economy`, `codexHelperAgentsHarnessWork` at `off`, `codexCheckerSkillCatalog` at `full` (read with `getSetting`), so the settings written on 8 and 9 December are the defaults a fresh copy carries.

Rows read from `/tmp/aio-lt-queue-ad80418f/session-policy/2026-12-21.jsonl` on the test Mac (names and counts only):

1. **Chat at `full`** (`setSetting('codexHelperAgentsChats','full')`, then a Codex chat "reply pong, no tools", answered; 19:44:11 UTC). Row: `sessionKind chat`, `level full`, `applied true`, `rejectedKeys []`, `catalog native`, `configKeys` = `features.multi_agent_v2.multi_agent_mode_hint_text`, `model_post_turn_compact_threshold_percent`, `tool_output_token_limit`. Hint key present; no `agents.*` keys (full does not limit helpers).
2. **Chat at `economy`** (setting back to `economy`, second chat, answered; 19:46:41 UTC). Row: `level economy`, `applied true`, `rejectedKeys []`, `catalog native`, `configKeys` = `agents.default_subagent_reasoning_effort`, `agents.max_concurrent_threads_per_session`, `features.multi_agent_v2.multi_agent_mode_hint_text`, `model_post_turn_compact_threshold_percent`, `tool_output_token_limit`. Hint key present, plus the two helper-limit keys.
3. **Plan Queue checker on Codex** (`planQueueLiveTestFixtureStart`, small fixture, workers Claude, verifiers Codex; parent was the economy chat; 19:48:17 UTC). Row: `sessionKind plan-queue`, `level off` (the harness-work setting), `applied true`, `catalog capped` (the list is shown, capped at 1,500 tokens), and `configKeys` = `agents.enabled`, `model_context_window`, `model_post_turn_compact_threshold_percent`, `skills.max_context_tokens`, `tool_output_token_limit`: no `skills.include_instructions`, so the list is not switched off. The matching `required-skills` row for the same thread says `queueRole verifier`, `catalogOmitted false`, `skills ["task-completion-gate"]`. No checker-arm field on any row.

Two points where the check's wording and the evidence differ, recorded rather than smoothed over:

- The session-policy log records key names only, never values, so the sentences cannot be read from a row. The sentence rule is the code's (`helperAgentConfig` in `src/main/cli/adapters/codex/codex-thread-policy.ts`): `economy` gets both sentences ("Start helpers only when asked…" and "Pass fork_turns=\"none\"…"); `full` gets only the second, the clean-start sentence. So the second sentence is in both chats, and the first sentence is the one only `economy` has; the step's "second sentence only at `full`" is the opposite way round from the code. `npm run test:quiet -- src/main/cli/adapters/codex/codex-thread-policy.spec.ts` passed (36 tests) and asserts exactly that text for each level. I did not read the sentences out of a live Codex thread (the copy leaves no readable rollout for them).
- Each chat also wrote a second thread row a few seconds after the first, with the same level and keys and no instance id (a helper thread Codex started itself, not a second chat). Not investigated further.

Result: hint key in both chats' rows, checker row shows the skills list (capped, not omitted): LC8 passed. Cleanup: fixture run removed (`cancelledRun false`, it had finished), both chats terminated, `/tmp/aio-lt-queue-ad80418f-work` deleted on the test Mac, copy stopped with `dev-app.js stop --port 9652` (port answers nothing).

## Evidence run — 2026-12-21, request text

Added after verification round 1. This run records what Harness sends; the section above remains the record of the logged keys and the checker row. It also replaces that section's two "points where the check's wording and the evidence differ".

Copy: same port and data folder, rebuilt from the queue worktree (commit `f23ef176e`, the same as local `main` at the time) and run on the test Mac, started 22:04 UTC with `--needs codex`. To read the requests, the Node inspector was opened on the copy's own main process (`kill -USR1`, listening on the test Mac's `127.0.0.1:9229`) and `AppServerClientBase.prototype.request` was wrapped in memory to note the `config` of each `thread/start` or `thread/resume` and the thread id that came back. The wrapper passed every request through unchanged and recorded nothing else. No source or built file was edited, and stopping the copy removed it.

Then one signed-in Codex chat at `full` and one at `economy`, each sent "reply pong, no tools" and each answered "pong". Four `thread/start` requests were captured, two per chat, with identical `config` within each pair:

| `codexHelperAgentsChats` | Sent (UTC) | `features.multi_agent_v2.multi_agent_mode_hint_text`, exactly as sent | Other keys in the same `config` |
| --- | --- | --- | --- |
| `full` | 22:11:56.734, 22:11:57.191 | `Pass fork_turns="none" and put everything the helper needs in the message.` | `tool_output_token_limit` 6000, `model_post_turn_compact_threshold_percent` 70 |
| `economy` | 22:12:13.549, 22:12:14.567 | `Start helpers only when asked or when the work is independent and long. Pass fork_turns="none" and put everything the helper needs in the message.` | `agents.default_subagent_reasoning_effort` `medium`, `agents.max_concurrent_threads_per_session` 2, `tool_output_token_limit` 6000, `model_post_turn_compact_threshold_percent` 70 |

This is what Step 6 asks for: the clean-start sentence at both levels, the start rule at `economy` only. Each captured thread id has a `session-policy/2026-12-21.jsonl` row with the same level, `applied true`, `rejectedKeys []` and exactly these keys. It shows the request Harness sent; Codex's reply does not echo the settings, so it does not show what Codex then did with the sentences.

The second request and row in each pair are Harness's own spare Codex process (the copy's log says `App-server thread started fresh`, then `Warm process ready`), not a helper thread Codex started, as the section above guessed.

`npm run test:quiet -- src/main/cli/adapters/codex/codex-thread-policy.spec.ts` passed again (36 tests, exit 0). The checker was not run again.

Result: LC8 passed. Cleanup: both chats ended, `codexHelperAgentsChats` left at `economy`, `/tmp/aio-lt-queue-ad80418f-work` deleted on the test Mac, copy stopped with `dev-app.js stop --port 9652` (port answers nothing), local helper scripts deleted. The copy's data folder, holding the rows both runs cite, was then deleted from the test Mac.
